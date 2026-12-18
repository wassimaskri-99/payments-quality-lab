function fn() {
  // baseUrl comes from -DbaseUrl (see pom.xml); payments-api in mock mode by default
  var baseUrl = karate.properties['baseUrl'] || 'http://localhost:3000';
  karate.configure('connectTimeout', 5000);
  karate.configure('readTimeout', 5000);
  // how the API stores its data (memory or postgres), from -Dpersistence; empty = kafka-down.feature is not run
  return { baseUrl: baseUrl, persistence: karate.properties['persistence'] };
}
