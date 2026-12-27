# Design

The MDX pair embeds one inline fieldset. Its API lives under the existing comments Worker route. Only the published post manifest can enable the poll. Use an independent Turnstile action, the existing origin and edge guards, and a poll-only per-minute IP counter. The IP does not identify a voter.

Issue a signed random host cookie for this poll only. Its digest is the anonymous key in D1. A unique constraint preserves the first answer even if two requests arrive together. One browser profile represents a device. Clearing site data or changing profiles makes a new identity. No fingerprinting or login.

Deployment is separate: after approval, apply 0003 to a test database, build both posts, update the post manifest and deploy the Worker before exposing the page. Verify the form and counts with a real browser. For rollback, restore the previous Worker and site together. Keep the vote table intact.
