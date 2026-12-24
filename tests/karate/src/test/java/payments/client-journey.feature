@smoke @regression
Feature: The journey of a real client — from the form to the payment result, with the accidents of real life

  # The pay-in itself is not served yet (POST /payins, PQL-07): this follows what the API sees today.

  Background:
    * url baseUrl
    * callonce read('classpath:common/setup.feature')

  Scenario Outline: <who> registers with a typo, double-clicks, comes back later; Mangopay then says the payment <outcome>
    * def key = data.key()
    * def payer = { firstName: '<firstName>', lastName: "<lastName>", email: '#(data.email())' }

    # 1. a typo in the email: refused, and the key is still free for the corrected form
    Given path 'users'
    And header Idempotency-Key = key
    And request { firstName: '<firstName>', lastName: "<lastName>", email: 'alex.smith@' }
    When method post
    Then status 400

    # 2. the corrected form, sent twice by a double click: one payer
    * def clicks = concurrent.post(baseUrl + '/users', { 'Idempotency-Key': key }, payer, 2)
    * match each clicks contains { status: 201 }
    * match clicks[0].body == clicks[1].body
    * def id = clicks[0].body.id

    # 3. the client comes back: same person, nothing altered on the way
    Given path 'users', id
    When method get
    Then status 200
    And match response == contract.schema('User')
    And match response contains payer

    # 4. Mangopay notifies the payment, then its result, then the result again (it had no answer in 2 s)
    * def rid = data.resourceId()
    * def notify =
      """
      function(type, date) {
        return karate.http(baseUrl + '/hooks/mangopay').param('EventType', type).param('RessourceId', rid).param('Date', date).get().body.status;
      }
      """
    * match notify('PAYIN_NORMAL_CREATED', '1766000000') == 'published'
    * match notify('<result>', '1766000090') == 'published'
    * match notify('<result>', '1766000090') == 'duplicate'

    Examples:
      | who           | firstName    | lastName  | outcome   | result                 |
      | Zoé-Hélène    | Zoé-Hélène   | Lefèvre   | succeeded | PAYIN_NORMAL_SUCCEEDED |
      | Seán O'Connor | Seán         | O'Connor  | failed    | PAYIN_NORMAL_FAILED    |
      | وسيم          | وسيم         | بن علي    | succeeded | PAYIN_NORMAL_SUCCEEDED |
