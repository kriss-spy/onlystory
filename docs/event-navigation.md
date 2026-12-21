# Event and story navigation

The library opens a game's event list. Selecting an event opens its stories at
`/games/:game/events/:event`; each story retains its existing reader URL and
saved passage IDs. Main-story volumes and other named collections use the same
navigation level as events.

`collectionId` identifies event membership. The existing `story` label supplies
the event title. An imported story without explicit placement belongs to the
main route. Its `order` is the source order within that route.

A side story supplies explicit placement metadata, for example:

```json
{
  "collectionId": "an-event",
  "placement": {
    "kind": "side",
    "branch": "memories",
    "title": "Memories",
    "after": "a-main-story-id"
  }
}
```

Stories in the same branch and with the same anchor form their own ordered
sequence. They appear indented after the anchor, while the main route's line
continues past them. Next-story navigation and fast-forward follow either the
main route or the current branch. A side branch ends without forcing a
transition into the main route. The reader's return link leads back to the
event or the page from which the story was opened.

Omitting `after` places a branch under “Outside the main timeline.” An anchor
that is not present in the import also leaves the branch there, keeping its
stories accessible without guessing their chronology. Search retains the main
anchor when a side story matches. The reader's chapter panel uses the same
ordering and indentation.

Large events stay on this same page. Optional `chapter: { id, title, order }`
metadata groups their stories into collapsible sections, such as 上篇, 中篇 and
下篇 for 伊利昂之围. Side branches remain inside their chapter. The initial open
section contains the most recently saved story, or the first chapter for a new
reader. Explicit fold choices persist locally across reloads. Search expands
matching sections without replacing those choices. Main-route continuation
crosses chapter boundaries; it never enters an optional branch automatically.

The current 金翅雀与橄榄枝 export supplies 24 catalog entries in source order,
without confirmed side-story placement metadata. All 24 remain on the source
route. No side-story classification was inferred from titles or numeric IDs.
Fictional design checks exercise anchored sequences and independent branches;
they remain outside the normal imported library.

Event and story links support direct entry, reload and new tabs. Returning from
reading restores event scroll position and the game catalog's search context.
Large event lists and story lists are virtualized above 80 entries. Small lists
remain ordinary semantic lists with selectable, searchable text. Layouts use
the existing light/dark tokens and compact download controls.

## Blue Archive reading routes

Open **Reading routes** in the Blue Archive catalog. The main route includes
the main chapters, Decagrammaton and their linked events. The community route
adds selected events and group stories. Both preserve collection URLs,
membership and passage progress. Ordinary collection links keep their own order.

- `/games/ba/routes/main` and `/games/ba/routes/chronology` support search with
  `q` and opening a section with `at=<scenario group>`.
- Reader links carry `route=main` or `route=chronology`. Next, fast-forward and
  auto reading use the same next group. Reading pauses for an import or a missing
  catalog entry. Use **Downloads → Storage** to sync or import the BA catalog.
  The reader prefers the current region and accepts the other region if it is
  the only one in the catalog with that scenario group.
- The routes use the JP scenario tables and replay order. The
  [community guide](https://steamcommunity.com/sharedfiles/filedetails/?id=3573062837)
  informs the optional placements and divides EX chapter 1 after episode 13.
  The main route keeps EX chapter 1 together before Vol F. Both put EX chapter
  2 after EX chapter 1 and Vol F Afterword 2. Prerequisites guide the order
  without restricting where readers may start.
- Vol F uses event 821 after chapter 2 episode 20, 822 after chapter 3 episode
  15 (the game gate references reissue 50822), and 823 after chapter 4 episode 6. EX chapter 3 uses event 854 replays 1–26 after episode 10 and 27–29
  after episode 21. Replay 23 has three groups. Repeated omnibus entries from
  other collections are excluded.

The data in `src/ba-route-data.json` comes from JP `ScenarioModeDBSchema`.
Regenerate with `node scripts/build-ba-search.mjs` using the synced pinned
databases. EX groups follow Series1 SpecialOperation episode order, front
groups before back groups. Chapter prerequisites map each ClearedModeId to
its final scenario group. Other chapter and event groups come from the search
index. Tests check the curated sequence against those prerequisites, both
sides of each event detour and the full main-story manifest.
