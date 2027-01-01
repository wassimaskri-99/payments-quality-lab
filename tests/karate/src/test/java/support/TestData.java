package support;

import java.security.SecureRandom;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Test data, unique on every call, so scenarios run in parallel and in any order without sharing state.
 * Only reserved domains (RFC 2606) and fake names: nothing here is personal data.
 *
 * <p>Used from Karate as {@code data} (common/setup.feature): {@code data.key()}, {@code data.payer()}...
 */
public final class TestData {

    public static final TestData INSTANCE = new TestData();

    private static final String DOMAIN = "@example.com";

    /** First and last names real forms receive: accents, hyphen, apostrophe, space, one letter, other alphabets. */
    private static final List<List<String>> PEOPLE = List.of(
            List.of("Alex", "Smith"), List.of("Zoé-Hélène", "Lefèvre"), List.of("Seán", "O'Connor"),
            List.of("Mohamed Ali", "Ben Salah"), List.of("Łukasz", "Żółć"), List.of("Li", "Ó"),
            List.of("وسيم", "بن علي"), List.of("Ada", "van der Berg"));
    private static final String CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

    private final AtomicInteger next = new AtomicInteger();
    private final SecureRandom random = new SecureRandom();

    private TestData() {}

    public String uuid() {
        return UUID.randomUUID().toString();
    }

    /**
     * A valid, unique Idempotency-Key. A UUID, as Mangopay recommends: the API accepts 16 to 64 letters, digits,
     * "-" or "_" ({@link #keyOfLength} for the limits).
     */
    public String key() {
        return uuid();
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

    /** A valid CreateUserRequest body with a unique email, each call another person of PEOPLE. */
    public Map<String, Object> payer() {
        List<String> person = PEOPLE.get(Math.floorMod(next.getAndIncrement(), PEOPLE.size()));
        Map<String, Object> payer = new LinkedHashMap<>();
        payer.put("firstName", person.get(0));
        payer.put("lastName", person.get(1));
        payer.put("email", email());
        return payer;
    }

    /** A valid CreateAccountRequest body: a person of {@link #payer} and a password of this run, written nowhere. */
    public Map<String, Object> account() {
        Map<String, Object> account = payer();
        account.put("password", password());
        return account;
    }

    /** Random, so that no password is in the repository, even one that opens nothing. */
    public String password() {
        return passwordOfLength(40);
    }

    /** A random password of exactly {@code length} characters, valid or not depending on the length. */
    public String passwordOfLength(int length) {
        String source = "a sentence " + hex() + hex() + hex() + hex();
        if (length < 1 || length > source.length()) {
            throw new IllegalArgumentException("password length must be between 1 and " + source.length());
        }
        return source.substring(source.length() - length);
    }

    public String repeat(String text, int times) {
        return text.repeat(times);
    }

    /** The id of a Mangopay pay-in, unique: the webhook deduplication key is built from it. */
    public String resourceId() {
        return providerId("payin");
    }

    /** An id as Mangopay writes them, unique: type, "_m_" and a ULID, e.g. user_m_01JQVHDG0S0TJP5KFX029211BF. */
    public String providerId(String type) {
        StringBuilder id = new StringBuilder(type).append("_m_01");
        for (int i = 0; i < 24; i++) id.append(CROCKFORD.charAt(random.nextInt(CROCKFORD.length())));
        return id.toString();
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
