## ADDED Requirements

### Requirement: Personal journal

The site SHALL place the author and recent stories before the engineering profile.

#### Scenario: Reader opens the home page

- **WHEN** a reader opens either language
- **THEN** the reader sees the author and can open recent posts without a script.

### Requirement: Language navigation

The site SHALL avoid empty language filters and links to missing translations.

#### Scenario: Reader changes language

- **WHEN** a translated post exists
- **THEN** the language link opens its counterpart.

#### Scenario: Reader leaves a localized archive

- **WHEN** the archive page has no counterpart
- **THEN** the reader can reach the other archive.
