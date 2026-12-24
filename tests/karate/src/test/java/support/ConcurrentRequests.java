package support;

import com.intuit.karate.JsonUtils;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;

/**
 * Sends several requests at once. Karate sends one request at a time, so a race (double click, client retry,
 * Mangopay sending a notification twice) needs its own client.
 *
 * <p>Each result is {@code { status, body, headers }}, headers with lower-case names and their first value.
 */
public final class ConcurrentRequests {

    public static final ConcurrentRequests INSTANCE = new ConcurrentRequests();

    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

    private ConcurrentRequests() {}

    /** The same POST, {@code times} times. */
    public List<Map<String, Object>> post(String url, Map<String, Object> headers, Object body, int times) {
        return postAll(url, headers, Collections.nCopies(times, body));
    }

    /** One POST for each body, all with the same headers. */
    public List<Map<String, Object>> postAll(String url, Map<String, Object> headers, List<Object> bodies) {
        return sendAll(bodies.stream()
                .map(body -> request(url, headers)
                        .header("Content-Type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(JsonUtils.toJson(body)))
                        .build())
                .collect(Collectors.toList()));
    }

    /** The same GET, {@code times} times. */
    public List<Map<String, Object>> get(String url, int times) {
        return sendAll(Collections.nCopies(times, request(url, Map.of()).build()));
    }

    private static HttpRequest.Builder request(String url, Map<String, Object> headers) {
        HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(20));
        headers.forEach((name, value) -> request.header(name, String.valueOf(value)));
        return request;
    }

    private List<Map<String, Object>> sendAll(List<HttpRequest> requests) {
        if (requests.size() < 2) {
            throw new IllegalArgumentException("a concurrent call needs at least 2 requests");
        }
        List<CompletableFuture<HttpResponse<String>>> sent = new ArrayList<>();
        requests.forEach(request -> sent.add(client.sendAsync(request, HttpResponse.BodyHandlers.ofString())));
        return sent.stream().map(future -> result(future.join())).collect(Collectors.toList());
    }

    private static Map<String, Object> result(HttpResponse<String> response) {
        Map<String, Object> headers = new LinkedHashMap<>();
        response.headers().map().forEach((name, values) -> headers.put(name.toLowerCase(Locale.ROOT), values.get(0)));
        ContractConformance.recordCurrent(
                response.request().method(), response.uri().toString(), response.statusCode(), headers.keySet());
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("status", response.statusCode());
        result.put("body", response.body().isEmpty() ? null : JsonUtils.fromJson(response.body()));
        result.put("headers", headers);
        return result;
    }
}
