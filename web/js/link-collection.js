// Linksammlung in Entdecken: Quellen der eigenen Bestenlisten und weitere Empfehlungsseiten.
// Nur Seiten mit Empfehlungen oder frei erlaubten E-Books aufnehmen, keine Download-Sammlungen.

import { html, render } from '/kit/js/dom.js';
import { fragment } from './html.js';
import { api } from './api.js';

const GROUPS = [
  {
    id: 'kuratiert',
    title: 'Ausgewählt von Menschen',
    links: [
      ['Five Books', 'https://fivebooks.com/', 'Fachleute empfehlen fünf Bücher zu ihrem Thema'],
      ['NPR Books We Love', 'https://apps.npr.org/best-books/', 'Jahresempfehlungen mit Filtern, ab 2013'],
      ['Book DNA', 'https://bookdna.com/', 'Autoren stellen Themenlisten zusammen'],
      ['Whichbook', 'https://www.whichbook.net/', 'Suche nach Stimmung'],
      ['The Book Rex', 'https://thebookrex.com/', 'Romane nach Genre und Motiven'],
      ['Dan’s Library', 'https://rentry.co/danslibrary/', 'Persönliche Auswahl'],
      ['GoodBooks', 'https://www.goodbooks.io/', 'Empfehlungen bekannter Personen'],
      ['Read This Twice', 'https://readthistwice.com/', 'Empfehlungen bekannter Personen'],
      ['Most Recommended Books', 'https://www.mostrecommendedbooks.com/', 'Empfehlungen bekannter Personen'],
      ['Mind Expanding Books', 'https://mindexpandingbooks.com/', 'Bücher, die den Blick weiten'],
    ],
  },
  {
    id: 'preise',
    title: 'Preise, Ranglisten und Kritiken',
    links: [
      ['Book Awards', 'https://rentry.co/bookawards/', 'Verzeichnis von Literaturpreisen weltweit'],
      ['The Book Prize Index', 'https://book-prize-index.vercel.app/', 'Datenbank der Literaturpreise'],
      ['LibraryThing Awards', 'https://www.librarything.com/award', 'Gewinner und Nominierte'],
      ['Book Marks', 'https://bookmarks.reviews/', 'Kritiken im Überblick'],
      ['The Greatest Literature', 'https://editoreric.com/', 'Klassiker und Kanon'],
      ['Greater Books', 'http://www.greaterbooks.com/', 'Leselisten und Kanon'],
      ['5000 Best', 'http://5000best.com/books/', 'Rangliste mit 5000 Büchern'],
    ],
  },
  {
    id: 'community',
    title: 'Aus der Community',
    links: [
      ['StoryGraph', 'https://www.thestorygraph.com/', 'Persönliche Vorschläge nach Stimmung und Genre'],
      ['r/suggestmeabook', 'https://www.reddit.com/r/suggestmeabook/', 'Nach Empfehlungen fragen'],
      ['r/TrueLit Top 100', 'https://www.reddit.com/r/TrueLit/wiki/top100lists', 'Gewählte Literaturlisten'],
      ['Reddit Reads', 'https://www.redditreads.com/', 'Oft genannte Bücher auf Reddit, Stand 2023'],
      ['HackerBooks', 'https://hackerbooks.org/', 'Empfehlungen aus Hacker News'],
      ['Hacker Recommended Books', 'https://hacker-recommended-books.vercel.app/', 'Empfehlungen aus Hacker News'],
    ],
  },
  {
    id: 'aehnlich',
    title: 'Ähnliches und Zufall',
    links: [
      ['Literature-Map', 'https://www.literature-map.com/', 'Ähnliche Autoren als Karte'],
      ['Gnooks', 'https://www.gnooks.com/', 'Ähnliche Autoren finden'],
      ['TasteDive', 'https://tastedive.com/books', 'Ähnliche Bücher finden'],
      ['Readow', 'https://readow.ai/', 'Vorschläge per KI'],
      ['Break the Bubble', 'https://abooklike.foo/escape', 'Bücher außerhalb deines Geschmacks'],
      ['RecommendMeABook', 'https://recommendmeabook.com/', 'Erste Seite lesen, dann erst den Titel sehen'],
      ['Uncovered', 'https://uncovered.ink/', 'Bücher über ihre ersten Seiten entdecken'],
    ],
  },
  {
    id: 'comics',
    title: 'Comics und Manga',
    links: [
      ['ComicBookRoundup', 'https://comicbookroundup.com/', 'Comic-Kritiken im Überblick'],
      ['ComicBookCanon', 'https://www.comicbookcanon.com/', 'Comic-Bestenlisten'],
      ['r/Marvel', 'https://www.reddit.com/r/Marvel/wiki/faq', 'Einstieg in Marvel-Comics'],
      ['r/DCcomics', 'https://www.reddit.com/r/DCcomics/wiki/recommended', 'Einstieg in DC-Comics'],
      ['MangaUpdates', 'https://www.mangaupdates.com/', 'Manga-Datenbank'],
      ['Anime-Planet', 'https://anime-planet.com/', 'Manga-Empfehlungen'],
      ['Kitsu', 'https://kitsu.io/', 'Manga-Empfehlungen'],
    ],
  },
  {
    id: 'ebooks',
    title: 'Freie E-Books und Ausleihe',
    links: [
      ['Project Gutenberg', 'https://www.gutenberg.org/', 'Gemeinfreie E-Books, vor allem auf Englisch'],
      ['Projekt Gutenberg-DE', 'https://www.projekt-gutenberg.org/', 'Deutschsprachige Klassiker online lesen'],
      ['Standard Ebooks', 'https://standardebooks.org/', 'Sorgfältig gesetzte gemeinfreie E-Books'],
      ['Onleihe', 'https://www.onleihe.net/', 'E-Books mit Bibliotheksausweis leihen'],
    ],
  },
];

function groupHtml({ id, title, links }, open) {
  return html`
    <details class="settings-more" data-link-group="${id}"${open ? ' open' : ''}>
      <summary class="settings-more-sum"><span>${title} <span class="meta-label">${links.length}</span></span></summary>
      <ul class="disc-links" role="list">
        ${links.map(([name, url, text]) => html`
          <li><a class="disc-link" href="${url}" target="_blank" rel="noopener noreferrer">
            <strong>${name} <span aria-hidden="true">↗</span></strong>
            <span class="meta-label">${text}</span>
          </a></li>`)}
      </ul>
    </details>`;
}

/** Mountet die Linksammlung. Die Quellen der Bestenlisten kommen vom Server und bleiben so immer aktuell. */
export async function mountLinkCollection(host) {
  render(host, html`${GROUPS.map((g) => groupHtml(g, false))}`);
  try {
    const lists = await api.booklists();
    const links = lists.filter((l) => l.source_url).map((l) => [l.title, l.source_url, l.source_label]);
    if (links.length) {
      host.prepend(fragment(groupHtml({ id: 'bestenlisten', title: 'Quellen deiner Bestenlisten', links }, true)));
    }
  } catch { /* Die Bestenlisten melden den Fehler in ihrem eigenen Bereich. */ }
}
