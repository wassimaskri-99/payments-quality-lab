package support;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.intuit.karate.Match;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class ContractTest {

    private static final String OPEN_API = String.join("\n",
            "openapi: 3.0.3",
            "components:",
            "  schemas:",
            "    Money:",
            "      type: object",
            "      required: [value, currency]",
            "      properties:",
            "        value: { type: integer, minimum: 1, maximum: 100 }",
            "        currency: { type: string, enum: [EUR, USD] }",
            "    User:",
            "      type: object",
            "      required: [id, email, amount]",
            "      properties:",
            "        id: { type: string, pattern: '^usr_[a-z0-9]{3}$' }",
            "        email: { type: string, format: email }",
            "        nickname: { type: string, minLength: 2 }",
            "        amount: { $ref: '#/components/schemas/Money' }",
            "    Error:",
            "      type: object",
            "      required: [code]",
            "      properties:",
            "        code: { type: string, enum: [NOT_FOUND, VALIDATION_ERROR] }");

    private final Contract contract = Contract.parse(OPEN_API);

    private boolean matches(Object actual, String schema) {
        return Match.evaluate(actual).isEqualTo(contract.schema(schema)).pass;
    }

    @Test
    void aResponseThatFollowsTheContractMatches() {
        Map<String, Object> user = Map.of("id", "usr_ab1", "email", "ada@example.com", "nickname", "ad",
                "amount", Map.of("value", 25, "currency", "EUR"));
        assertTrue(matches(user, "User"));
    }

    @Test
    void anOptionalFieldMayBeAbsent() {
        assertTrue(matches(Map.of("id", "usr_ab1", "email", "ada@example.com",
                "amount", Map.of("value", 1, "currency", "USD")), "User"));
    }

    @Test
    void eachRuleOfTheContractRefusesAWrongValue() {
        Map<String, Object> money = Map.of("value", 25, "currency", "EUR");
        List<Map<String, Object>> wrong = List.of(
                Map.of("email", "ada@example.com", "amount", money),                                  // id missing
                Map.of("id", "usr_ab1x", "email", "ada@example.com", "amount", money),                // pattern, anchored
                Map.of("id", "usr_ab1", "email", "not-an-email", "amount", money),                    // format email
                Map.of("id", "usr_ab1", "email", "ada@example.com", "nickname", "a", "amount", money), // minLength
                Map.of("id", "usr_ab1", "email", "ada@example.com", "amount", Map.of("value", 101, "currency", "EUR")),
                Map.of("id", "usr_ab1", "email", "ada@example.com", "amount", Map.of("value", 25, "currency", "GBP")),
                Map.of("id", "usr_ab1", "email", "ada@example.com", "amount", money, "iban", "FR76")); // extra field
        for (Map<String, Object> user : wrong) {
            assertTrue(!matches(user, "User"), "should be refused: " + user);
        }
    }

    @Test
    void anUnknownSchemaFailsInsteadOfMatchingAnything() {
        IllegalArgumentException error = assertThrows(IllegalArgumentException.class, () -> contract.schema("Usr"));
        assertTrue(error.getMessage().contains("Usr"));
    }

    @Test
    void theErrorCodesComeFromTheContract() {
        assertEquals(List.of("NOT_FOUND", "VALIDATION_ERROR"), contract.errorCodes());
    }

    @Test
    void theRealContractsOfTheLabAreReadable() {
        Contract payments = Contract.load("../../contracts/payments-api.yaml");
        Contract ledger = Contract.load("../../contracts/ledger-view.yaml");
        for (String name : List.of("Health", "Ready", "HookAck", "User", "Error")) {
            assertTrue(payments.schema(name) instanceof Map, name);
        }
        assertTrue(ledger.schema("Entry").containsKey("eventId"));
        assertTrue(payments.errorCodes().contains("IDEMPOTENCY_KEY_REUSED"));
    }
}
