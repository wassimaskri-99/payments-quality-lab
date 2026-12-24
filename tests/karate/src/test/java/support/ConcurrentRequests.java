package support;

import com.intuit.karate.JsonUtils;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

/**
 * Sends the same POST several times at once. Karate sends one request at a time, so a race (double click,
 * client retry) needs its own client.
 *
 * <p>From Karate: {@code concurrent.post(url, headers, body, times)}, each result being
 * {@code { status, body, replayed }} where {@code replayed} is the Idempotent-Replayed header ('' if absent).
 */
public final class ConcurrentRequests {

    public static final ConcurrentRequests INSTANCE = new ConcurrentRequests();

    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();

    private ConcurrentRequests() {}

    public List<Map<String, Object>> post(String url, Map<String, Object> headers, Object body, int times) {
        if (times < 2) {
            throw new IllegalArgumentException("a concurrent call needs at least 2 requests");
        }
        String json = JsonUtils.toJson(body);
        List<CompletableFuture<HttpResponse<String>>> sent = new ArrayList<>();
        for (int i = 0; i < times; i++) {
            HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(url))
                    .timeout(Duration.ofSeconds(20))
                    .header("Content-Type", "application/json");
            headers.forEach((name, value) -> request.header(name, String.valueOf(value)));
            sent.add(client.sendAsync(request.POST(HttpRequest.BodyPublishers.ofString(json)).build(),
                    HttpResponse.BodyHandlers.ofString()));
        }
        List<Map<String, Object>> results = new ArrayList<>();
        for (CompletableFuture<HttpResponse<String>> future : sent) {
            HttpResponse<String> response = future.join();
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("status", response.statusCode());
            result.put("body", response.body().isEmpty() ? null : JsonUtils.fromJson(response.body()));
            result.put("replayed", response.headers().firstValue("idempotent-replayed").orElse(""));
            results.add(result);
        }
        return results;
    }
}
