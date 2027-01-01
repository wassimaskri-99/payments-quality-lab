package support;

import com.intuit.karate.JsonUtils;
import com.intuit.karate.RuntimeHook;
import com.intuit.karate.core.ScenarioRuntime;
import com.intuit.karate.http.HttpRequest;
import com.intuit.karate.http.Response;
import java.io.IOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.ConcurrentSkipListSet;

/**
 * Compares every answer of the services under test with their OpenAPI contracts, whatever the scenario checks:
 * a status the contract does not declare, or a missing X-Request-Id, is a violation. It also reports which declared
 * answers the run never saw, so a gap in the suite is visible instead of unknown.
 *
 * <p>Only the operations of the contracts are looked at: unknown routes, /__test/* and WireMock are not.
 */
public final class ContractConformance implements RuntimeHook {

    private static final String REQUEST_ID = "x-request-id";

    /** The run in progress, for the calls that do not go through Karate's own HTTP client. */
    private static volatile ContractConformance current;

    private record Service(String name, String baseUrl, List<Contract.Operation> operations) {}

    private final List<Service> services = new ArrayList<>();
    private final Set<String> seen = new ConcurrentSkipListSet<>();
    private final Set<String> violations = new ConcurrentSkipListSet<>();

    ContractConformance() {}

    /** An empty URL: that service does not take part in this run. */
    public static ContractConformance start(String contractsDir, String apiUrl, String ledgerUrl) {
        ContractConformance conformance = new ContractConformance();
        conformance.add("payments-api", apiUrl, Contract.load(contractsDir + "/payments-api.yaml"));
        conformance.add("ledger-view", ledgerUrl, Contract.load(contractsDir + "/ledger-view.yaml"));
        current = conformance;
        return conformance;
    }

    void add(String name, String baseUrl, Contract contract) {
        if (!baseUrl.isEmpty()) services.add(new Service(name, baseUrl, contract.operations()));
    }

    static void recordCurrent(String method, String url, int status, Set<String> headers) {
        ContractConformance conformance = current;
        if (conformance != null) conformance.record(method, url, status, headers);
    }

    @Override
    public void afterHttpCall(HttpRequest request, Response response, ScenarioRuntime scenario) {
        record(request.getMethod(), request.getUrl(), response.getStatus(),
                response.getHeadersWithLowerCaseNames().keySet());
    }

    void record(String method, String url, int status, Set<String> headers) {
        for (Service service : services) {
            if (!url.startsWith(service.baseUrl())) continue;
            String path = URI.create(url.split("\\?", 2)[0]).getRawPath();
            for (Contract.Operation operation : service.operations()) {
                if (operation.matches(method, path)) check(operation, status, headers);
            }
            return;
        }
    }

    private void check(Contract.Operation operation, int status, Set<String> headers) {
        String answer = operation.name() + " -> " + status;
        Map<String, Set<String>> declared = operation.responses();
        if (!declared.containsKey(String.valueOf(status))) {
            violations.add(answer + ": status not declared");
            return;
        }
        seen.add(answer);
        if (declared.get(String.valueOf(status)).contains(REQUEST_ID) && !headers.contains(REQUEST_ID)) {
            violations.add(answer + ": no X-Request-Id");
        }
    }

    public List<String> violations() {
        return List.copyOf(violations);
    }

    /** Declared answers this run never saw. Operations planned for later (x-planned-in) are left out. */
    List<String> unseen() {
        Set<String> declared = new TreeSet<>();
        for (Service service : services) {
            for (Contract.Operation operation : service.operations()) {
                if (operation.planned()) continue;
                operation.responses().keySet().forEach(status -> declared.add(operation.name() + " -> " + status));
            }
        }
        declared.removeAll(seen);
        return List.copyOf(declared);
    }

    /** For the dashboard (tests/support/karate-dashboard): "GET /payins -> 200" seen, declared but not seen, or not declared. */
    public void writeTo(Path file) throws IOException {
        Map<String, Object> answers = Map.of("seen", List.copyOf(seen), "unseen", unseen(), "violations", violations());
        Files.writeString(file, JsonUtils.toJson(answers));
    }

    public String report() {
        return "contract answers seen: " + seen.size() + ", not seen by this run: " + unseen();
    }
}
