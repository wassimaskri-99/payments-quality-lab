function fn() {
  // Test data: unique per call, so scenarios run in parallel and in any order without sharing state.
  var uuid = function () {
    return java.util.UUID.randomUUID() + '';
  };
  var hex = function () {
    return uuid().replace(/-/g, '');
  };
  var repeat = function (text, times) {
    var out = '';
    for (var i = 0; i < times; i++) out += text;
    return out;
  };
  return {
    uuid: uuid,
    // first value of a response header, whatever its case (the result of karate.call keeps the raw names)
    headerOf: function (result, name) {
      var headers = result.responseHeaders;
      for (var key in headers) if (key.toLowerCase() == name.toLowerCase()) return headers[key][0];
      return null;
    },
    repeat: repeat,
    // Idempotency-Key: ^[A-Za-z0-9_-]{16,64}$
    key: function () {
      return 'karate-' + hex();
    },
    // a unique key of exactly `length` characters (unique: a key is remembered for 24 hours)
    keyOfLength: function (length) {
      return ('k' + hex() + hex() + hex()).substring(0, length);
    },
    // a fake address of a reserved domain (RFC 2606), unique per test
    email: function () {
      return 'karate.' + hex().substring(0, 12) + '@example.com';
    },
    // a valid email of exactly `length` characters (the domain part is 12 characters)
    emailOfLength: function (length) {
      return repeat('a', length - 12) + '@example.com';
    },
    payer: function () {
      return { firstName: 'Ada', lastName: 'Lovelace', email: 'karate.' + hex().substring(0, 12) + '@example.com' };
    },
    // id of a Mangopay resource, unique per test (the webhook dedup key is built from it)
    resourceId: function () {
      return 'payin_karate_' + hex();
    },
    // the webhook Date parameter: Unix time in seconds, as Mangopay sends it
    unixTime: function () {
      return Math.floor(java.lang.System.currentTimeMillis() / 1000) + '';
    }
  };
}
