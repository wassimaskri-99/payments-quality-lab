@outage @exclusive
Feature: Outage — PostgreSQL stops answering: a clean 503 everywhere, and everything works again afterwards

  # npm run test:karate:outage: the API and the ledger-worker reach a real PostgreSQL through a switch that cuts every connection.
  # The accounts, the payment and the sessions are made before the cut. @exclusive: the database is shared by every request.

  Background:
    * if (!databaseSwitchUrl) karate.fail('@outage needs -DdatabaseSwitchUrl: use npm run test:karate:outage')
    * url baseUrl
    * callonce read('classpath:common/setup.feature')
    * def paid = callonce read('classpath:common/create-payin.feature')
    * def admin = callonce read('classpath:common/test-session.feature') { role: 'admin' }
    * def cookies = { user: '#(paid.cookie)', admin: '#(admin.cookie)', nobody: null }
    * def login = paid.payer.account
    * def database = function(state){ karate.call('classpath:common/database.feature', { down: state == 'down' }) }
    * configure afterScenario = function(){ database('up') }
    * def get = function(path, who, query){ return karate.call('classpath:common/get-as.feature', { path: path, cookie: cookies[who], query: query || {} }) }
    * def send = function(verb, path, who, body, key){ return karate.call('classpath:common/send-as.feature', { verb: verb, path: path, cookie: cookies[who], body: body, key: key || data.key() }) }

  Scenario Outline: GET <path> as <who> — 503 STORAGE_UNAVAILABLE, then 200 again
    * def path = '<path>'.replace('{payer}', paid.payin.payerId).replace('{payin}', paid.payin.id)
    * match get(path, '<who>').responseStatus == 200
    * database('down')
    * def res = get(path, '<who>')
    * match res.responseStatus == 503
    * match res.response == contract.schema('Error')
    * match res.response.code == 'STORAGE_UNAVAILABLE'
    * database('up')
    * match get(path, '<who>').responseStatus == 200

    Examples:
      | path                  | who   |
      | /session              | user  |
      | /users/{payer}        | user  |
      | /payins               | user  |
      | /payins/{payin}       | user  |
      | /admin/payins         | admin |
      | /admin/payins/{payin} | admin |
      | /admin/payers         | admin |
      | /admin/dashboard      | admin |

  Scenario Outline: <verb> <path> as <who> — 503 STORAGE_UNAVAILABLE, nothing half done: the same request works afterwards (<then>)
    * def path = '<path>'.replace('{payin}', paid.payin.id)
    * def body = <body>
    * def key = data.key()
    * database('down')
    * def res = send('<verb>', path, '<who>', body, key)
    * match res.responseStatus == 503
    * match res.response == contract.schema('Error')
    * match res.response.code == 'STORAGE_UNAVAILABLE'
    * database('up')
    * match send('<verb>', path, '<who>', body, key).responseStatus == <then>

    # the pay-in has not succeeded, so there is nothing to refund: 409 is the normal answer
    Examples:
      | verb   | path                          | who    | then | body                                                                                                                     |
      | POST   | /users                        | nobody | 201  | data.payer()                                                                                                             |
      | POST   | /accounts                     | nobody | 201  | data.account()                                                                                                           |
      | POST   | /session                      | nobody | 200  | { email: '#(login.email)', password: '#(login.password)' }                                                           |
      | PUT    | /account/password             | user   | 204  | { currentPassword: '#(login.password)', newPassword: '#(login.password)' }                                               |
      | POST   | /payins                       | user   | 201  | { payerId: '#(paid.payin.payerId)', amount: { value: 2500, currency: 'EUR' }, returnUrl: 'http://localhost:5173/retour' } |
      | POST   | /admin/payins/{payin}/refunds | admin  | 409  | { amount: { value: 100, currency: 'EUR' } }                                                                              |

  Scenario: signing out while the database is down says 503: the session is still open, and closes afterwards
    * def me = call read('classpath:common/session.feature')
    * def signOut = function(){ return karate.call('classpath:common/send-as.feature', { verb: 'delete', path: '/session', cookie: me.cookie, body: '' }) }
    * def mySession = function(){ return karate.call('classpath:common/get-as.feature', { path: '/session', cookie: me.cookie }).responseStatus }
    * database('down')
    * def res = signOut()
    * match res.responseStatus == 503
    * match res.response == contract.schema('Error')
    * database('up')
    * match mySession() == 200
    * match signOut().responseStatus == 204
    * match mySession() == 401

  Scenario: a notification of Mangopay is not accepted, so it is sent again, and published once
    * def rid = data.resourceId()
    * def notify = function(){ return karate.call('classpath:common/notify.feature', { type: 'PAYIN_NORMAL_SUCCEEDED', resourceId: rid, date: '1766000060' }) }
    * database('down')
    * def res = notify()
    * match res.responseStatus == 503
    * match res.response.code == 'STORAGE_UNAVAILABLE'
    * database('up')
    * match notify().response == { status: 'published' }
    * match notify().response == { status: 'duplicate' }

  Scenario: the API stays alive (/health 200) but asks for no more traffic (/ready 503)
    * database('down')
    * match get('/health', 'nobody').responseStatus == 200
    * def ready = get('/ready', 'nobody')
    * match ready.responseStatus == 503
    * match ready.response.code == 'NOT_READY'
    * database('up')
    * match get('/ready', 'nobody').responseStatus == 200

  Scenario Outline: ledger-worker, GET <path> — 503 STORAGE_UNAVAILABLE, then 200 again
    * url ledgerUrl
    * database('down')
    Given path '<path>'
    When method get
    Then status 503
    And match response == ledgerContract.schema('Error')
    And match response.code == 'STORAGE_UNAVAILABLE'
    * database('up')
    Given path '<path>'
    When method get
    Then status 200

    Examples:
      | path    |
      | entries |
      | totals  |
