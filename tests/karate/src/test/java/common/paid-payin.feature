@ignore
Feature: Reusable step — a new payer pays (or does something else) on the page of Mangopay, returned as `payin` with the `cookie` of the payer (optional: choice)

  # The buttons of that page (mocks/mangopay/payment-page.ts): pay, decline, cancel... Then Mangopay notifies the API.
  Scenario:
    * def started = call read('classpath:common/create-payin.feature')
    * def cookie = started.cookie
    * configure followRedirects = false
    Given url started.payin.redirectUrl + '/' + karate.get('choice', 'pay')
    And request ''
    When method post
    Then status 303
    * configure retry = { count: 40, interval: 250 }
    Given url baseUrl
    And path 'payins', started.payin.id
    And header Cookie = cookie
    And retry until response.status != 'CREATED'
    When method get
    * def payin = response
    * def payer = started.payer.user
