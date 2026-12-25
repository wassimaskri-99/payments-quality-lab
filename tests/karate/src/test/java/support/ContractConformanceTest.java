package support;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.intuit.karate.JsonUtils;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class ContractConformanceTest {

    private static final String URL = "http://api";
    private static final Set<String> WITH_ID = Set.of("x-request-id");
    private static final String CONTRACT = """
            paths:
              /users:
                post: { responses: { '201': { headers: { X-Request-Id: {} } }, '400': { $ref: '#/components/responses/Bad' } } }
              /users/{id}:
                get: { responses: { '200': {} } }
              /later:
                get: { x-planned-in: PQL-07, responses: { '200': {} } }
            components:
              responses: { Bad: { headers: { X-Request-Id: {} } } }
              schemas: { Any: { type: object } }
            """;

    private final ContractConformance conformance = new ContractConformance();

    ContractConformanceTest() {
        conformance.add("api", URL, Contract.parse(CONTRACT));
    }

    @Test
    void declaredAnswersAreCountedAndTheOthersListed() {
        conformance.record("POST", URL + "/users", 201, WITH_ID);
        conformance.record("GET", URL + "/users/usr_1?x=1", 200, Set.of());
        assertEquals(List.of(), conformance.violations());
        assertEquals(List.of("POST /users -> 400"), conformance.unseen());
    }

    @Test
    void theAnswersAreWrittenForTheDashboard(@TempDir Path folder) throws IOException {
        conformance.record("POST", URL + "/users", 201, WITH_ID);
        conformance.record("POST", URL + "/users", 500, WITH_ID);
        Path file = folder.resolve("contract-answers.json");
        conformance.writeTo(file);
        Map<?, ?> answers = (Map<?, ?>) JsonUtils.fromJson(Files.readString(file));
        assertEquals(List.of("POST /users -> 201"), answers.get("seen"));
        assertEquals(List.of("GET /users/{id} -> 200", "POST /users -> 400"), answers.get("unseen"));
        assertEquals(List.of("POST /users -> 500: status not declared"), answers.get("violations"));
    }

    @Test
    void aStatusOutsideTheContractIsAViolation() {
        conformance.record("POST", URL + "/users", 500, WITH_ID);
        assertEquals(List.of("POST /users -> 500: status not declared"), conformance.violations());
    }

    @Test
    void aMissingRequestIdIsAViolationAlsoBehindARef() {
        conformance.record("POST", URL + "/users", 400, Set.of());
        assertEquals(List.of("POST /users -> 400: no X-Request-Id"), conformance.violations());
    }

    @Test
    void whatIsNotAnOperationOfTheContractIsIgnored() {
        conformance.record("PUT", URL + "/__test/event-bus", 204, Set.of());
        conformance.record("DELETE", URL + "/users", 404, Set.of());
        conformance.record("GET", "http://wiremock/users/1", 500, Set.of());
        assertEquals(List.of(), conformance.violations());
    }
}
