@ignore
Feature: Reusable step — one Mangopay notification, whatever the answer (arguments: type, resourceId, date)

  Scenario:
    Given url baseUrl
    And path 'hooks', 'mangopay'
    And params { EventType: '#(type)', RessourceId: '#(resourceId)', Date: '#(date)' }
    When method get
