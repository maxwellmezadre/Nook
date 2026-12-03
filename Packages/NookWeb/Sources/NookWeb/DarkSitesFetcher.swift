// Licensed under GPL-3.0. See LICENSE.
//
//  DarkSitesFetcher.swift
//  Nook
//
//  Fetches the cross-origin stylesheets and images Dark Reader cannot read itself (CORS).
//  The page chooses the URL and can read the reply, so the fetch carries no cookies or
//  credentials, stays off the local network, and is capped in size. See DarkSitesFetchPolicy.
//

import Foundation
import NookTweaks

final class DarkSitesFetcher: @unchecked Sendable {
    static let shared = DarkSitesFetcher()

    private let queue: OperationQueue = {
        let queue = OperationQueue()
        queue.name = "DarkSitesFetcher"
        queue.maxConcurrentOperationCount = 1   // one delegate callback at a time, so a task's state needs no lock
        queue.qualityOfService = .utility
        return queue
    }()
    private let normal: URLSession
    private let privateSession: URLSession

    private static func session(cache: URLCache, queue: OperationQueue) -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = cache
        config.requestCachePolicy = .useProtocolCachePolicy
        config.timeoutIntervalForRequest = 15
        config.timeoutIntervalForResource = 30
        return URLSession(configuration: config, delegate: nil, delegateQueue: queue)
    }

    private init() {
        let bundle = Bundle.main.bundleIdentifier ?? "Nook"
        let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent(bundle).appendingPathComponent("DarkSitesFetch")
        normal = Self.session(cache: URLCache(memoryCapacity: 8_000_000, diskCapacity: 100_000_000, directory: directory), queue: queue)
        // A private window leaves nothing on disk.
        privateSession = Self.session(cache: URLCache(memoryCapacity: 8_000_000, diskCapacity: 0, directory: nil), queue: queue)
    }

    func fetch(_ request: DarkSitesFetchRequest) async -> DarkSitesFetchReply? {
        guard DarkSitesFetchPolicy.allows(request.url, pageURL: request.pageURL) else { return nil }
        var urlRequest = URLRequest(url: request.url)
        urlRequest.httpMethod = "GET"
        urlRequest.httpShouldHandleCookies = false
        urlRequest.setValue(request.kind == .css ? "text/css,*/*;q=0.1" : "image/*,*/*;q=0.8", forHTTPHeaderField: "Accept")
        let session = request.isPrivate ? privateSession : normal
        let cache = session.configuration.urlCache
        return await withCheckedContinuation { continuation in
            let delegate = TaskDelegate(request: request, cache: cache, queue: queue, continuation: continuation)
            let task = session.dataTask(with: urlRequest)
            task.delegate = delegate
            task.resume()
        }
    }
}

/// One fetch. Every callback runs on the fetcher's serial queue.
private final class TaskDelegate: NSObject, URLSessionDataDelegate {
    private let request: DarkSitesFetchRequest
    private let cache: URLCache?
    private let queue: OperationQueue
    private var continuation: CheckedContinuation<DarkSitesFetchReply?, Never>?
    private var data = Data()
    private var response: HTTPURLResponse?
    private var failed = false
    private var finished = false
    private var metrics: URLSessionTaskMetrics?

    init(request: DarkSitesFetchRequest, cache: URLCache?, queue: OperationQueue, continuation: CheckedContinuation<DarkSitesFetchReply?, Never>) {
        self.request = request
        self.cache = cache
        self.queue = queue
        self.continuation = continuation
    }

    private var cap: Int { DarkSitesFetchPolicy.maxBytes[request.kind.rawValue] ?? 0 }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let http = response as? HTTPURLResponse, http.statusCode == 200,
              DarkSitesFetchPolicy.accepts(mimeType: http.mimeType, kind: request.kind.rawValue),
              http.expectedContentLength <= Int64(cap)   // -1 (unknown) passes; the bytes are counted below
        else {
            failed = true
            completionHandler(.cancel)
            return
        }
        self.response = http
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        self.data.append(data)
        if self.data.count > cap {
            failed = true
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        guard let url = newRequest.url, DarkSitesFetchPolicy.allows(url, pageURL: request.pageURL) else {
            failed = true
            completionHandler(nil)
            return
        }
        completionHandler(newRequest)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
        self.metrics = metrics
        resolveIfReady()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        finished = true
        if error != nil || failed { return resolve(nil) }
        if metrics != nil { return resolveIfReady() }
        // The metrics normally come first. If they have not, wait briefly: a reply with no
        // address to check is refused.
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 2) { [weak self] in
            guard let self else { return }
            self.queue.addOperation { self.resolve(nil) }
        }
    }

    private func resolveIfReady() {
        guard finished, let metrics else { return }
        resolve(verified(metrics))
    }

    /// The reply, if every connection it came over was to an address the page may reach.
    private func verified(_ metrics: URLSessionTaskMetrics) -> DarkSitesFetchReply? {
        guard let response, let mime = response.mimeType?.lowercased() else { return nil }
        var ok = !metrics.transactionMetrics.isEmpty
        for transaction in metrics.transactionMetrics {
            guard let url = transaction.request.url, DarkSitesFetchPolicy.allows(url, pageURL: request.pageURL) else { ok = false; break }
            switch transaction.resourceFetchType {
            case .localCache:
                continue            // vetted when it was stored: a refused reply is removed from the cache below
            default:
                // Through a proxy the address is the proxy's, which the person set up; it resolves the host.
                if transaction.isProxyConnection { continue }
                if let address = transaction.remoteAddress, DarkSitesFetchPolicy.allowsRemoteAddress(address, pageURL: request.pageURL) {
                    continue
                }
                ok = false
            }
            break
        }
        guard ok else {
            for transaction in metrics.transactionMetrics { cache?.removeCachedResponse(for: transaction.request) }
            return nil
        }
        if request.kind == .css {
            guard let utf8 = DarkSitesFetchPolicy.utf8CSS(data, textEncodingName: response.textEncodingName) else { return nil }
            return DarkSitesFetchReply(data: utf8, mimeType: mime)
        }
        return DarkSitesFetchReply(data: data, mimeType: mime)
    }

    private func resolve(_ reply: DarkSitesFetchReply?) {
        guard let continuation else { return }
        self.continuation = nil
        data = Data()
        continuation.resume(returning: reply)
    }
}
