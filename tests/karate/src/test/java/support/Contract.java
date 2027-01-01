package support;

import com.intuit.karate.JsonUtils;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Turns the schemas of an OpenAPI contract (contracts/*.yaml) into Karate fuzzy-match templates, so a response is
 * checked against the contract itself: a field added, renamed or removed in the contract changes the test with it.
 *
 * <pre>
 *   required field -> '#...'    optional field -> '##...'
 *   match response == contract.schema('User')   // no field outside the contract is accepted
 * </pre>
 *
 * A Java object, unlike a JavaScript closure, keeps its state when Karate passes it from one feature to another
 * (callonce, call): that is why the helpers of this suite are written in Java.
 */
public final class Contract {

    private static final Set<String> METHODS = Set.of("get", "post", "put", "patch", "delete");
    private static final String DATE_TIME = "\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})";
    private static final String EMAIL = "[^\\s@]+@[^\\s@]+\\.[^\\s@]+";
    private static final String UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

    private final Map<String, Object> schemas;
    private final List<Operation> operations;

    private Contract(Map<String, Object> schemas, List<Operation> operations) {
        this.schemas = schemas;
        this.operations = operations;
    }

    /**
     * One operation of the contract, e.g. {@code POST /users}.
     *
     * @param planned written before the code that serves it (x-planned-in)
     * @param responses declared statuses, each with the names (lower case) of its headers
     */
    public record Operation(String method, String path, boolean planned, Map<String, Set<String>> responses) {

        public String name() {
            return method + " " + path;
        }

        boolean matches(String otherMethod, String otherPath) {
            return method.equalsIgnoreCase(otherMethod) && otherPath.matches(path.replaceAll("\\{[^}]+}", "[^/]+"));
        }
    }

    public List<Operation> operations() {
        return operations;
    }

    /** Reads an OpenAPI document (YAML or JSON) from disk. */
    public static Contract load(String path) {
        try {
            return parse(Files.readString(Path.of(path), StandardCharsets.UTF_8));
        } catch (IOException e) {
            throw new UncheckedIOException("cannot read the contract " + path, e);
        }
    }

    /** Parses an OpenAPI document given as text. */
    @SuppressWarnings("unchecked")
    public static Contract parse(String openApi) {
        Map<String, Object> document = (Map<String, Object>) JsonUtils.fromYaml(openApi);
        Map<String, Object> components = (Map<String, Object>) document.getOrDefault("components", Map.of());
        Map<String, Object> schemas = (Map<String, Object>) components.get("schemas");
        if (schemas == null || schemas.isEmpty()) {
            throw new IllegalArgumentException("the contract has no components.schemas");
        }
        return new Contract(schemas, readOperations(document, components));
    }

    @SuppressWarnings("unchecked")
    private static List<Operation> readOperations(Map<String, Object> document, Map<String, Object> components) {
        Map<String, Object> shared = (Map<String, Object>) components.getOrDefault("responses", Map.of());
        List<Operation> operations = new ArrayList<>();
        ((Map<String, Map<String, Object>>) document.getOrDefault("paths", Map.of())).forEach((path, item) ->
                item.forEach((method, value) -> {
                    if (!METHODS.contains(method)) return;
                    Map<String, Object> operation = (Map<String, Object>) value;
                    Map<String, Set<String>> responses = new LinkedHashMap<>();
                    ((Map<String, Map<String, Object>>) operation.get("responses")).forEach((status, response) ->
                            responses.put(status, headersOf(response, shared)));
                    operations.add(new Operation(
                            method.toUpperCase(Locale.ROOT), path, operation.containsKey("x-planned-in"), responses));
                }));
        return List.copyOf(operations);
    }

    @SuppressWarnings("unchecked")
    private static Set<String> headersOf(Map<String, Object> response, Map<String, Object> shared) {
        Object ref = response.get("$ref");
        Map<String, Object> resolved = ref == null ? response
                : (Map<String, Object>) shared.get(ref.toString().substring(ref.toString().lastIndexOf('/') + 1));
        return ((Map<String, Object>) resolved.getOrDefault("headers", Map.of())).keySet().stream()
                .map(name -> name.toLowerCase(Locale.ROOT))
                .collect(Collectors.toSet());
    }

    /** The fuzzy-match template of one schema; an unknown name fails loudly instead of matching anything. */
    public Map<String, Object> schema(String name) {
        Object template = template(definition(name), true);
        if (!(template instanceof Map)) {
            throw new IllegalArgumentException("schema " + name + " is not an object with properties");
        }
        @SuppressWarnings("unchecked")
        Map<String, Object> map = (Map<String, Object>) template;
        return map;
    }

    /** The error codes the contract declares in Error.code: an undeclared code is a contract break. */
    @SuppressWarnings("unchecked")
    public List<String> errorCodes() {
        Map<String, Object> properties = (Map<String, Object>) definition("Error").get("properties");
        Map<String, Object> code = (Map<String, Object>) properties.get("code");
        return new ArrayList<>((List<String>) code.get("enum"));
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> definition(String name) {
        Object schema = schemas.get(name);
        if (schema == null) {
            throw new IllegalArgumentException("schema " + name + " is not in the contract " + schemas.keySet());
        }
        return (Map<String, Object>) schema;
    }

    @SuppressWarnings("unchecked")
    private Object template(Map<String, Object> schema, boolean required) {
        Object ref = schema.get("$ref");
        if (ref != null) {
            String target = ref.toString();
            return template(definition(target.substring(target.lastIndexOf('/') + 1)), required);
        }
        if ("object".equals(schema.get("type")) && schema.get("properties") instanceof Map) {
            // an optional nested object is only checked for its type; the schema of its own resource checks it
            if (!required) {
                return "##object";
            }
            List<String> mandatory = (List<String>) schema.getOrDefault("required", List.of());
            Map<String, Object> out = new LinkedHashMap<>();
            ((Map<String, Object>) schema.get("properties")).forEach((key, value) ->
                    out.put(key, template((Map<String, Object>) value, mandatory.contains(key))));
            return out;
        }
        return (required ? "#" : "##") + leaf(schema);
    }

    @SuppressWarnings("unchecked")
    private static String leaf(Map<String, Object> schema) {
        Object type = schema.get("type");
        if (schema.get("enum") instanceof List) {
            String values = ((List<Object>) schema.get("enum")).stream()
                    .map(value -> JsonUtils.toJson(value))
                    .collect(Collectors.joining(","));
            return "? [" + values + "].indexOf(_) >= 0";
        }
        if ("string".equals(type)) {
            if (schema.get("pattern") != null) {
                return "regex " + fullMatch(schema.get("pattern").toString());
            }
            Object format = schema.get("format");
            if ("uuid".equals(format)) return "regex " + UUID;
            if ("date-time".equals(format)) return "regex " + DATE_TIME;
            if ("email".equals(format)) return "regex " + EMAIL;
            return withBounds("string", schema, "_.length");
        }
        if ("integer".equals(type) || "number".equals(type)) {
            return withBounds("number", schema, "_");
        }
        if ("boolean".equals(type)) return "boolean";
        if ("array".equals(type)) return "array";
        return "present";
    }

    /** Karate's #regex already matches the whole value: the anchors of the contract are dropped. */
    private static String fullMatch(String pattern) {
        String out = pattern.startsWith("^") ? pattern.substring(1) : pattern;
        return out.endsWith("$") ? out.substring(0, out.length() - 1) : out;
    }

    private static String withBounds(String karateType, Map<String, Object> schema, String subject) {
        List<String> checks = new ArrayList<>();
        boolean text = "string".equals(karateType);
        Object min = schema.get(text ? "minLength" : "minimum");
        Object max = schema.get(text ? "maxLength" : "maximum");
        if (min != null) checks.add(subject + " >= " + min);
        if (max != null) checks.add(subject + " <= " + max);
        return checks.isEmpty() ? karateType : karateType + "? " + String.join(" && ", checks);
    }
}
