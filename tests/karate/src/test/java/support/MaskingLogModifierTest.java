package support;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import org.junit.jupiter.api.Test;

class MaskingLogModifierTest {

    private final MaskingLogModifier masking = MaskingLogModifier.INSTANCE;

    @Test
    void theLocalPartOfAnEmailIsMaskedInRequestsAndResponses() {
        assertEquals("{\"email\":\"***@example.com\"}", masking.request("/users", "{\"email\":\"ada.lovelace@example.com\"}"));
        assertEquals("a: ***@example.com, b: ***@test.org",
                masking.response("/users", "a: x@example.com, b: y.z+1@test.org"));
    }

    @Test
    void textWithoutEmailIsUntouched() {
        assertEquals("{\"code\":\"NOT_FOUND\"}", masking.response("/users/1", "{\"code\":\"NOT_FOUND\"}"));
        assertNull(masking.request("/health", null));
    }
}
