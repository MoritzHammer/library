// Isolierte Testdaten. Keine Produktivdaten.
export const YEAR = new Date().getFullYear();
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

const OWN = ['physical', 'digital', 'both', 'library'];
const GENRES = ['Science-Fiction', 'Fantasy', 'Krimi', 'Sachbuch'];

export const publicUser = {
  username: 'anna',
  display_name: 'Anna Test',
  public_profile: true,
  public_reading: true,
  public_wishlist: true,
  accept_suggestions: false,
};

export const publicLibraryBooks = Array.from({ length: 60 }, (_, i) => ({
  id: `pub-${i + 1}`,
  title: i === 0 ? 'Dune' : `Testbuch ${String(i + 1).padStart(2, '0')}`,
  authors: [i === 0 ? 'Frank Herbert' : `Autorin ${i % 5}`],
  genres: [GENRES[i % GENRES.length]],
  series: null,
  ownership: OWN[i % OWN.length],
  added_at: iso(YEAR - 1, (i % 12) + 1, 1),
  rating: (i % 5) * 2,
  page_count: 200 + i,
  has_cover: false,
  cover_version: 0,
  status: 'read',
}));

export const publicLibrary = {
  user: publicUser,
  library: publicLibraryBooks,
  wishlist: Array.from({ length: 20 }, (_, i) => ({
    id: `wish-${i + 1}`,
    title: i === 0 ? 'Wunschbuch' : `Wunsch ${String(i + 1).padStart(2, '0')}`,
    authors: ['Jemand'],
    ownership: 'none',
    wishlist_rank: 10 - (i % 10),
    has_cover: false,
    cover_version: 0,
  })),
  currently_reading: [],
};

export const emptyUser = {
  username: 'leer',
  display_name: 'Leer Test',
  public_profile: true,
  public_reading: true,
  public_wishlist: true,
  accept_suggestions: false,
};

export const emptyLibrary = { user: emptyUser, library: [], wishlist: [], currently_reading: [] };

// Nur "Aktuell am Lesen" öffentlich: Bestand und Wunschliste bleiben aus.
export const readerUser = {
  username: 'leser',
  display_name: 'Leser Test',
  public_profile: false,
  public_reading: true,
  public_wishlist: false,
  accept_suggestions: false,
};

export const readerLibrary = {
  user: readerUser,
  library: [],
  wishlist: [],
  currently_reading: [{
    id: 'lese-1',
    title: 'Aktuelles Buch',
    authors: ['Autorin'],
    genres: [],
    series: null,
    ownership: 'physical',
    added_at: iso(YEAR, 1, 1),
    rating: null,
    page_count: 300,
    current_page: 120,
    progress_pct: 40,
    has_cover: false,
    cover_version: 0,
    status: 'reading',
  }],
};

export const publicUsers = [
  { ...publicUser, library_count: publicLibraryBooks.length, reading_count: 0, wishlist_count: 20 },
  { ...emptyUser, library_count: 0, reading_count: 0, wishlist_count: 0 },
  { ...readerUser, library_count: 0, reading_count: 1, wishlist_count: 0 },
];

export function publicBookDetail(id) {
  const b = publicLibraryBooks.find((x) => x.id === id);
  if (!b) return null;
  return { ...b, description: 'Beschreibung', user: publicUser, on_wishlist: false, isbn: null, publisher: null, published_date: null };
}

// Private Bibliothek: 5 Abschlüsse im aktuellen Jahr, 7 im Vorjahr.
export const appBooks = Array.from({ length: 12 }, (_, i) => {
  const thisYear = i < 5;
  return {
    id: `b${i + 1}`,
    title: `Privatbuch ${i + 1}`,
    authors: ['Autor'],
    genres: [],
    status: 'read',
    ownership: 'digital',
    page_count: 100,
    finished_at: thisYear ? iso(YEAR, 1, i + 1) : iso(YEAR - 1, 3, i + 1),
    started_at: thisYear ? iso(YEAR, 1, i + 1) : iso(YEAR - 1, 2, i + 1),
    added_at: iso(YEAR - 2, 1, 1),
    created_at: `${iso(YEAR - 2, 1, 1)}T10:00:${String(i).padStart(2, '0')}Z`,
    has_cover: false,
    cover_version: 0,
    files: [],
    shelves: [],
    wishlist_rank: null,
  };
});

export const me = {
  version: '9.9.9',
  username: 'tester',
  display_name: 'Tester',
  auth_mode: 'single',
  is_admin: false,
  sync_status: {},
  // Einrichtung und Tour erledigt: andere Tests bleiben unberührt (T87).
  onboarding_done: true,
  tour_done: true,
};

export const GOAL_TARGET = 10;

export function statsFor(yearParam) {
  const year = yearParam && yearParam !== 'all' ? Number(yearParam) : null;
  const goalYear = year ?? YEAR;
  const finishedIn = (y) => appBooks.filter((b) => b.finished_at.startsWith(String(y)));
  const period = year ? finishedIn(year) : appBooks;
  const goalBooks = finishedIn(goalYear);
  return {
    year,
    mode: 'finished',
    available_years: [YEAR, YEAR - 1],
    goal: goalYear === YEAR ? { year: YEAR, target_books: GOAL_TARGET, target_pages: null, target_authors: null, target_genres: null, target_continents: null } : null,
    goal_progress: { year: goalYear, books_read: goalBooks.length, pages_read: goalBooks.length * 100 },
    totals: {
      total_books: appBooks.length,
      read_books: appBooks.length,
      reading_books: 0,
      unread_books: 0,
      abandoned_books: 0,
      books_with_files: 0,
      books_without_files: appBooks.length,
      period_books_read: period.length,
      period_pages_read: period.length * 100,
      all_time_pages_read: appBooks.length * 100,
      distinct_authors_read: 1,
      distinct_genres_read: 0,
      distinct_continents_read: 0,
      avg_rating: null,
      avg_pages_per_book: 100,
      avg_days_per_book: 1,
      pages_per_day: 100,
      longest_book: null,
      shortest_book: null,
      fastest_book: null,
    },
    monthly: [],
    genres: [],
    ratings: [],
    authors: [],
    continents: [],
    uncached_authors: 0,
    reading_dna: {
      archetype: 'Test', archetype_hint: '', top_genres: [], length_buckets: [], decades: [],
      favorite_decade: null, avg_pages: 100, avg_rating: null, pace_pages_per_day: null,
    },
    backlog: { unread_books: 0, unread_pages: 0, unread_books_with_pages: 0, estimated_years: null, basis_pages_per_day: 25 },
    recent_finished: [],
  };
}

export function activityFor() {
  return {
    year: null,
    today: iso(new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate()),
    today_pages: 0,
    today_minutes: 0,
    today_entries: 0,
    current_streak: 0,
    longest_streak: 0,
    total_reading_days: 0,
    daily: [],
    recent: [],
    book_speeds: [],
  };
}
