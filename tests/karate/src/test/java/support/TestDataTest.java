package support;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;

class TestDataTest {

    private final TestData data = TestData.INSTANCE;

    @Test
    void anIdempotencyKeyIsUniqueAndValidForMangopayToo() {
        assertTrue(data.key().matches("[A-Za-z0-9-]{16,36}"));
        assertNotEquals(data.key(), data.key());
    }

    @Test
    void lengthsAreExact() {
        for (int length : List.of(15, 16, 64, 65)) {
            assertEquals(length, data.keyOfLength(length).length());
        }
        for (int length : List.of(13, 44, 254, 255)) {
            String email = data.emailOfLength(length);
            assertEquals(length, email.length());
            assertTrue(email.endsWith("@example.com"));
        }
        assertEquals(128, data.resourceIdOfLength(128).length());
        assertEquals(10, data.resourceIdOfLength(10).length());
    }

    @Test
    void anImpossibleLengthIsRefused() {
        assertThrows(IllegalArgumentException.class, () -> data.keyOfLength(0));
        assertThrows(IllegalArgumentException.class, () -> data.emailOfLength(12));
    }

    @Test
    void twoPayersNeverShareAnEmail() {
        assertNotEquals(data.payer().get("email"), data.payer().get("email"));
        assertNotEquals(data.emailOfLength(254), data.emailOfLength(254));
    }

    @Test
    void anAccountIsAPayerWithAPasswordOfItsOwn() {
        Map<String, Object> account = data.account();
        assertEquals(Set.of("firstName", "lastName", "email", "password"), account.keySet());
        assertEquals(40, String.valueOf(account.get("password")).length());
        assertNotEquals(account.get("password"), data.account().get("password"));
        for (int length : List.of(1, 11, 12, 128, 129)) {
            assertEquals(length, data.passwordOfLength(length).length());
        }
        assertThrows(IllegalArgumentException.class, () -> data.passwordOfLength(0));
    }

    @Test
    void aHeaderIsFoundWhateverItsCase() {
        Map<String, Object> result = Map.of("responseHeaders", Map.of("provider-attempts", List.of("3")));
        assertEquals("3", data.headerOf(result, "Provider-Attempts"));
        assertNull(data.headerOf(result, "Idempotent-Replayed"));
        assertNull(data.headerOf(Map.of(), "Provider-Attempts"));
    }

    @Test
    void theWebhookDateIsUnixTimeInSeconds() {
        assertTrue(data.unixTime().matches("\\d{10}"));
    }

    @Test
    void aProviderIdLooksLikeTheOnesOfMangopay() {
        assertTrue(data.providerId("user").matches("user_m_[0-9A-HJKMNP-TV-Z]{26}"));
        assertNotEquals(data.resourceId(), data.resourceId());
    }
}
