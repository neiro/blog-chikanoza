## ADDED Requirements

### Requirement: Shared choice

The site SHALL count one answer per signed browser identity for the published New Year poll.

#### Scenario: Vote again in another language

- **WHEN** a reader votes, switches language or retries an uncertain response
- **THEN** both pages show the same counts, and the first vote stays unchanged.

#### Scenario: Shared home network

- **WHEN** two browsers vote behind one IP within the rate limit
- **THEN** each identity can contribute one vote.

### Requirement: Protected submission

The Worker SHALL require the site origin, a valid cookie, one of three choices and a valid poll challenge. It SHALL limit request frequency by IP.

#### Scenario: Failure or unavailable poll

- **WHEN** a check fails, the request exceeds the limit, or the post is a draft
- **THEN** no vote is recorded. A recoverable error leaves the choice intact and allows retry.
