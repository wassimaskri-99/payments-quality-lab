package support;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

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
