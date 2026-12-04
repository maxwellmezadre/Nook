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

public final class DarkSitesFetcher: @unchecked Sendable {
    public static let shared = DarkSitesFetcher()

    private let queue: OperationQueue = {
        let queue = OperationQueue()
        queue.name = "DarkSitesFetcher"
        queue.maxConcurrentOperationCount = 1   // one delegate callback at a time, so a task's state needs no lock
        queue.qualityOfService = .utility
        return queue
    }()
    private let normal: URLSession
    private let privateSession: URLSession
    /// Private windows' copies, in memory only, until the last private window closes.
    private let privateCache = URLCache(memoryCapacity: 8_000_000, diskCapacity: 0, directory: nil)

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
        privateSession = Self.session(cache: privateCache, queue: queue)
    }

    /// When the website data or the cache is cleared: every partition goes.
    public func removeAllCachedResponses() {
        normal.configuration.urlCache?.removeAllCachedResponses()
        privateCache.removeAllCachedResponses()
    }

    /// When the last private window closes.
    public func removePrivateCachedResponses() {
        privateCache.removeAllCachedResponses()
    }

    /// `partition` names the page's data store and top site: the reply is cached under it only (see
    /// `DarkSitesFetchPolicy.cacheURL`).
    func fetch(_ request: DarkSitesFetchRequest, partition: String) async -> DarkSitesFetchReply? {
        guard DarkSitesFetchPolicy.allows(request.url, pageURL: request.pageURL),
              let url = DarkSitesFetchPolicy.cacheURL(request.url, partition: partition)
        else { return nil }
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = "GET"
        urlRequest.httpShouldHandleCookies = false
        urlRequest.setValue(request.kind == .css ? "text/css,*/*;q=0.1" : "image/*,*/*;q=0.8", forHTTPHeaderField: "Accept")
        let session = request.isPrivate ? privateSession : normal
        let cache = session.configuration.urlCache
        return await withCheckedContinuation { continuation in
            let delegate = TaskDelegate(request: request, partition: partition, cache: cache, queue: queue, continuation: continuation)
            let task = session.dataTask(with: urlRequest)
            delegate.task = task
            task.delegate = delegate
            task.resume()
        }
    }
}

/// One fetch. Every callback runs on the fetcher's serial queue.
private final class TaskDelegate: NSObject, URLSessionDataDelegate {
    private let request: DarkSitesFetchRequest
    private let partition: String
    private let cache: URLCache?
    private let queue: OperationQueue
    private var continuation: CheckedContinuation<DarkSitesFetchReply?, Never>?
    private var data = Data()
    private var response: HTTPURLResponse?
    private var failed = false
    private var finished = false
    private var metrics: URLSessionTaskMetrics?
    private var proposed: CachedURLResponse?
    weak var task: URLSessionDataTask?

    init(request: DarkSitesFetchRequest, partition: String, cache: URLCache?, queue: OperationQueue,
         continuation: CheckedContinuation<DarkSitesFetchReply?, Never>) {
        self.request = request
        self.partition = partition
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

    // Nothing reaches the shared cache until the reply has been verified (see `verified`).
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, willCacheResponse proposedResponse: CachedURLResponse,
                    completionHandler: @escaping (CachedURLResponse?) -> Void) {
        proposed = proposedResponse
        completionHandler(nil)
    }

    // The page must not make Nook answer a login with the person's own credentials or Kerberos ticket.
    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust {
            completionHandler(.performDefaultHandling, nil)
        } else {
            failed = true
            completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        // The target is cached in the same partition, whatever fragment the redirect gave it.
        guard let url = newRequest.url, DarkSitesFetchPolicy.allows(url, pageURL: request.pageURL),
              let partitioned = DarkSitesFetchPolicy.cacheURL(url, partition: partition)
        else {
            failed = true
            completionHandler(nil)
            return
        }
        var next = newRequest
        next.url = partitioned
        completionHandler(next)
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
        // Every transaction must be a network load whose remote address was checked. A proxy
        // connects for us and its DNS can disagree with ours, so a proxied reply is refused.
        guard !metrics.transactionMetrics.isEmpty else { return nil }
        var checked = true
        for transaction in metrics.transactionMetrics {
            guard let url = transaction.request.url, DarkSitesFetchPolicy.allows(url, pageURL: request.pageURL),
                  !transaction.isProxyConnection
            else { return nil }
            if transaction.resourceFetchType == .localCache { checked = false; continue }   // only ever stored once verified
            guard let address = transaction.remoteAddress,
                  DarkSitesFetchPolicy.allowsRemoteAddress(address, pageURL: request.pageURL)
            else { return nil }
        }
        // A local page's fetch skips the address check by design, so it must not feed the shared cache.
        if checked, !DarkSitesFetchPolicy.isLocalPage(request.pageURL), let proposed, let task {
            cache?.storeCachedResponse(proposed, for: task)
        }
        // Text for the page, made here rather than on the main actor: an image can be 10 MB.
        if request.kind == .css {
            guard let utf8 = DarkSitesFetchPolicy.utf8CSS(data, textEncodingName: response.textEncodingName) else { return nil }
            return DarkSitesFetchReply(body: String(decoding: utf8, as: UTF8.self), mimeType: mime)
        }
        return DarkSitesFetchReply(body: data.base64EncodedString(), mimeType: mime)
    }

    // A delegate freed before it resolved (metrics that came after completion) still answers the page.
    deinit { continuation?.resume(returning: nil) }

    private func resolve(_ reply: DarkSitesFetchReply?) {
        guard let continuation else { return }
        self.continuation = nil
        data = Data()
        continuation.resume(returning: reply)
    }
}
