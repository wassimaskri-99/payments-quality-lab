function fn(args) {
  // Sends the same POST `args.times` times at once with java.net.http (Karate itself sends one request at a time).
  // args: { url, headers: { name: value }, body: object, times } -> [{ status, body, headers }]
  var HttpClient = Java.type('java.net.http.HttpClient');
  var HttpRequest = Java.type('java.net.http.HttpRequest');
  var BodyPublishers = Java.type('java.net.http.HttpRequest.BodyPublishers');
  var BodyHandlers = Java.type('java.net.http.HttpResponse.BodyHandlers');
  var URI = Java.type('java.net.URI');
  var Duration = Java.type('java.time.Duration');

  var client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
  var json = JSON.stringify(args.body);
  var futures = [];
  for (var i = 0; i < args.times; i++) {
    var builder = HttpRequest.newBuilder(URI.create(args.url))
      .timeout(Duration.ofSeconds(20))
      .header('Content-Type', 'application/json');
    for (var name in args.headers) builder = builder.header(name, args.headers[name]);
    futures.push(client.sendAsync(builder.POST(BodyPublishers.ofString(json)).build(), BodyHandlers.ofString()));
  }
  var results = [];
  for (var j = 0; j < futures.length; j++) {
    var res = futures[j].join();
    results.push({
      status: res.statusCode(),
      body: JSON.parse(res.body()),
      replayed: res.headers().firstValue('idempotent-replayed').orElse('')
    });
  }
  return results;
}
