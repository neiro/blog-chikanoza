# Chikanoza

## Product

Vyacheslav Redkin's bilingual personal journal. Readers can meet him, open a story, browse past entries and write to him.

## Audience and voice

Friends, curious readers and colleagues (assumed). Start with a scene from a real trip. Use concrete details and dry humor. Keep the entries intact.

## Mood

A family photo album with an editor's eye. Warm paper, dark ink, a red pencil line and a photo from Seoul. No autoplay.

## Brand

Design system source: `src/components/CustomStyles.astro` and `src/assets/styles/tailwind.css`. Use the system font for navigation and Georgia for large titles. Keep the same line icons, focus rings and language controls across both locales.

## References

The Seoul gallery, the illustrated Surgut trip and the November entry. Visual review method: [Unslop by Damir Sokolovsky](https://heydamir.design/unslop), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

## Constraints

Use published images only. Keep both themes, article URLs and translation pairs. The site uses static HTML. Make navigation and reading work without scripts.

## Decisions log

2026-12-27: The New Year poll uses native radio buttons, one vote button and inline totals. Readers can retry verification without losing the selection. Both languages share the same results.

2026-12-26: Put the author and the journal before the engineering profile. Readers can reach the archive from any page.

| Component         | Location       | States                                                                                          |
| ----------------- | -------------- | ----------------------------------------------------------------------------------------------- |
| Navigation        | widgets/Header | Underline the active page. Support keyboard focus and compact screens.                          |
| Album             | home           | Start with the couple. Readers control the frame. Use a still frame for reduced motion.         |
| Journal           | blog/List      | Show dated titles. Allow missing covers and long names. Link to the other archive.              |
| Buttons and links | shared CSS     | Keep the hit area stable. Change color on hover and press. Add a focus ring for keyboard users. |

The journal needs no account, pending approval, background jobs or save states. The text stays visible while images load. The contact page opens the reader's mail app.

## Open questions

None for local preview.
