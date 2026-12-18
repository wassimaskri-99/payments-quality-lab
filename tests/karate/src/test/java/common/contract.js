function fn(spec) {
  // Turns an OpenAPI schema of contracts/*.yaml into a Karate fuzzy-match template, so every response is checked
  // against the contract itself: a field added, renamed or removed in the contract changes the test with it.
  //   required field -> '#...'   optional field -> '##...'   `match response == schema` = no extra field allowed
  var schemas = spec.components.schemas;

  var resolve = function (s) {
    if (s && s['$ref']) return schemas[s['$ref'].split('/').pop()];
    return s;
  };
  var regexOf = function (pattern) {
    // Karate's #regex is a full match: drop the anchors
    return pattern.replace(/^\^/, '').replace(/\$$/, '');
  };
  var bounds = function (s, subject) {
    var checks = [];
    if (s.minLength !== undefined) checks.push(subject + '.length >= ' + s.minLength);
    if (s.maxLength !== undefined) checks.push(subject + '.length <= ' + s.maxLength);
    if (s.minimum !== undefined) checks.push(subject + ' >= ' + s.minimum);
    if (s.maximum !== undefined) checks.push(subject + ' <= ' + s.maximum);
    return checks;
  };
  var leaf = function (s) {
    if (s.enum) return '? ' + JSON.stringify(s.enum) + '.indexOf(_) >= 0';
    if (s.type === 'string') {
      if (s.pattern) return 'regex ' + regexOf(s.pattern);
      if (s.format === 'uuid') return 'uuid';
      if (s.format === 'date-time') return 'regex \\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?(Z|[+-]\\d{2}:\\d{2})';
      if (s.format === 'email') return 'regex [^\\s@]+@[^\\s@]+\\.[^\\s@]+';
      var checks = bounds(s, '_');
      return checks.length ? 'string? ' + checks.join(' && ') : 'string';
    }
    if (s.type === 'integer' || s.type === 'number') {
      var checks2 = bounds(s, '_');
      return checks2.length ? 'number? ' + checks2.join(' && ') : 'number';
    }
    if (s.type === 'boolean') return 'boolean';
    if (s.type === 'array') return 'array';
    return 'present';
  };
  var template = function (s, required) {
    s = resolve(s);
    if (s.type === 'object' && s.properties) {
      // an optional nested object is only checked for its presence type; its own test checks the fields
      if (!required) return '##object';
      var out = {};
      var req = s.required || [];
      for (var key in s.properties) out[key] = template(s.properties[key], req.indexOf(key) >= 0);
      return out;
    }
    return (required ? '#' : '##') + leaf(s);
  };

  return {
    schema: function (name) {
      if (!schemas[name]) karate.fail('schema ' + name + ' is not in the contract');
      return template(schemas[name], true);
    },
    // the error codes the contract allows: an undeclared code fails the test
    errorCodes: schemas['Error'] ? schemas['Error'].properties.code.enum : []
  };
}
