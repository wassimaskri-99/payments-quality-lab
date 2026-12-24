@ignore
Feature: Shared setup — test data, concurrent calls and the response schemas read from the OpenAPI contracts

  # Called once per feature from its Background (callonce). The helpers are Java objects (package support):
  # unlike JavaScript closures, they keep their state when Karate passes them from one feature to another.
  Scenario:
    * def data = Java.type('support.TestData').INSTANCE
    * def concurrent = Java.type('support.ConcurrentRequests').INSTANCE
    * def Contract = Java.type('support.Contract')
    * def contract = Contract.load(contractsDir + '/payments-api.yaml')
    * def ledgerContract = Contract.load(contractsDir + '/ledger-view.yaml')
