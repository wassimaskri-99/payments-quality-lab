package support;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Test data, unique on every call, so scenarios run in parallel and in any order without sharing state.
 * Only reserved domains (RFC 2606) and fake names: nothing here is personal data.
 *
 * <p>Used from Karate as {@code data} (common/setup.feature): {@code data.key()}, {@code data.payer()}...
 */
public final class TestData {

    public static final TestData INSTANCE = new TestData();

    private static final String DOMAIN = "@example.com";

    private TestData() {}

    public String uuid() {
        return UUID.randomUUID().toString();
    }

    /** A valid Idempotency-Key (^[A-Za-z0-9_-]{16,64}$), unique: the API remembers a key for 24 hours. */
    public String key() {
        return "karate-" + hex();
    }

    /** A unique key of exactly {@code length} characters, valid or not depending on the length. */
    public String keyOfLength(int length) {
        String source = "k" + hex() + hex() + hex();
        if (length < 1 || length > source.length()) {
            throw new IllegalArgumentException("key length must be between 1 and " + source.length());
        }
        return source.substring(0, length);
    }

    /** A unique fake address. */
    public String email() {
        return "karate." + hex().substring(0, 12) + DOMAIN;
    }

    /** A valid email of exactly {@code length} characters (made unique within its local part). */
    public String emailOfLength(int length) {
        int local = length - DOMAIN.length();
        if (local < 1) {
            throw new IllegalArgumentException("an email needs more than " + DOMAIN.length() + " characters");
        }
        String unique = hex();
        String part = local <= unique.length() ? unique.substring(0, local) : unique + "a".repeat(local - unique.length());
        return part + DOMAIN;
    }

    /** A valid CreateUserRequest body with a unique email. */
    public Map<String, Object> payer() {
        Map<String, Object> payer = new LinkedHashMap<>();
        payer.put("firstName", "Ada");
        payer.put("lastName", "Lovelace");
        payer.put("email", email());
        return payer;
    }

    public String repeat(String text, int times) {
        return text.repeat(times);
    }

    /** The id of a Mangopay resource, unique: the webhook deduplication key is built from it. */
    public String resourceId() {
        return "payin_karate_" + hex();
    }

    /** A unique resource id of exactly {@code length} characters. */
    public String resourceIdOfLength(int length) {
        String id = resourceId();
        return id.length() >= length ? id.substring(0, length) : id + "x".repeat(length - id.length());
    }

    /** The webhook Date parameter: Unix time in seconds, as Mangopay sends it. */
    public String unixTime() {
        return Long.toString(System.currentTimeMillis() / 1000);
    }

    /**
     * First value of a response header, whatever its case, from the result of {@code karate.call}
     * (which keeps the raw header names). Null when the header is absent.
     */
    @SuppressWarnings("unchecked")
    public String headerOf(Map<String, Object> callResult, String name) {
        Object headers = callResult.get("responseHeaders");
        if (!(headers instanceof Map)) {
            return null;
        }
        for (Map.Entry<String, Object> header : ((Map<String, Object>) headers).entrySet()) {
            if (header.getKey().equalsIgnoreCase(name)) {
                Object value = header.getValue();
                if (value instanceof List && !((List<Object>) value).isEmpty()) {
                    return String.valueOf(((List<Object>) value).get(0));
                }
                return value == null ? null : value.toString();
            }
        }
        return null;
    }

    private static String hex() {
        return UUID.randomUUID().toString().replace("-", "");
    }
}
