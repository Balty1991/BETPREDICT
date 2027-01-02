// Tipuri pentru contractul de date BETPREDICT 3.0 (docs/data-contract.md, schema v1).
// Toate probabilitățile sunt 0–1, cotele zecimale, orele UTC ISO.

export type LegResult = 'won' | 'lost' | 'void' | 'half_won' | 'half_lost' | null;
export type MarketKind = '1x2' | 'double_chance' | 'draw_no_bet' | 'over_under' | 'btts' | 'corners' | string;

export interface Team { id: number | null; name: string; logo?: string | null }
export interface League { id: number | null; name: string; country?: string | null; logo?: string | null }

export interface Prediction {
  id: number | string;
  match_id: number;
  market: MarketKind;
  line: number | null;
  selection: string;
  label: string;
  p: number;
  p_model?: number | null;
  p_bsd?: number | null;
  p_market?: number | null;
  odds: number | null;
  odds_source?: string | null;
  /** casa de pariuri a cotei afișate: „Superbet” (jucabilă) sau „Consens piață (BSD)” */
  bookmaker?: string | null;
  odds_alt?: { superbet?: number; bsd_consensus?: number; pinnacle?: number; best?: number } | null;
  best_book?: string | null;
  odds_taken?: number | null;
  closing_odds?: number | null;
  /** CLV = cota publicată ÷ cota de la start − 1 */
  clv?: number | null;
  fair_odds?: number | null;
  edge?: number | null;
  ev?: number | null;
  value?: boolean;
  grade?: string | null;
  confidence?: number | null;
  /** „Siguranță” MIX 0–100 (șansă × încredere, mare doar dacă ambele sunt mari) */
  safety?: number | null;
  safety_high?: boolean;
  is_pick?: boolean;
  /** cea mai bună predicție a meciului, din toate piețele Superbet */
  is_best?: boolean;
  recommended?: boolean;
  robot_version?: string;
  market_healthy?: boolean;
  reasons?: string[];
  result?: LegResult;
  profit?: number | null;
  model_version?: string;
  created_at?: string;
  /** piața și id-urile Superbet (biletul precompletat) */
  sb_pick?: { market: string; outcome: string; ref?: string } | null;
  bb_picks?: Array<{ market: string; outcome: string; ref?: string }> | null;
  bb_steps?: string[] | null;
}

export interface Form {
  last?: number; played?: number; w?: number; d?: number; l?: number;
  gf?: number; ga?: number; ppm?: number; sequence?: string;
  venue?: { played?: number; ppm?: number } | null;
}

export interface H2H {
  total?: number; home_wins?: number; draws?: number; away_wins?: number;
  avg_goals?: number | null; over25_rate?: number | null; btts_rate?: number | null;
  recent?: Array<{ date?: string; home?: string; away?: string; score?: string }>;
}

export interface Absence { player: string; status?: string; return?: string | null; position?: string | null }

export interface MatchContext {
  form?: { home?: Form | null; away?: Form | null } | null;
  h2h?: H2H | null;
  standings?: {
    home?: { position?: number; points?: number; played?: number } | null;
    away?: { position?: number; points?: number; played?: number } | null;
    zone_home?: string | null; zone_away?: string | null;
  } | null;
  absences?: { home?: Absence[]; away?: Absence[] } | null;
}

export interface OddsMove { open?: number; now?: number; dir?: string }

export interface Match {
  id: number;
  kickoff_utc: string;
  status: string;
  league: League;
  home: Team;
  away: Team;
  round?: string | null;
  score?: { ft?: [number, number] | null; ht?: [number, number] | null; corners?: [number, number] | null } | null;
  minute?: number | null;
  odds?: Record<string, Record<string, number>>;
  odds_movement?: Record<string, Record<string, OddsMove>>;
  bsd_probabilities?: Record<string, Record<string, number>>;
  model?: {
    lambda_home?: number; lambda_away?: number; elo_home?: number; elo_away?: number;
    most_likely_score?: string; top_scores?: Array<{ score: string; p: number }>;
    /** Goluri și scoruri din prețul pieței (din 28.12); lipsesc la meciurile fără cote. */
    goals_home?: number; goals_away?: number; score_grid?: number[][];
  } | null;
  context?: MatchContext | null;
  /** link public spre meci pe superbet.ro (dacă meciul e asociat cu oferta Superbet) */
  superbet_url?: string | null;
  superbet_event_id?: string | null;
  predictions: Prediction[];
  pick_id?: number | string | null;
  /** cea mai bine plătită predicție a meciului la cote 1,30–1,50; `same_id` = e deja în `predictions` */
  best_pick?: (Prediction & { same_id?: number | string }) | null;
  /** Piața aleasă pentru acest meci (valoare, cea mai sigură, sau niciun pariu). */
  market_pick?: MarketPick | null;
}

export interface Day {
  schema?: string;
  date: string;
  timezone?: string;
  generated_at?: string;
  model_version?: string;
  min_odds?: number;
  odds_source?: string;
  count?: number;
  markets?: string[];
  matches: Match[];
  /** sursa folosită de frontend: contract nou sau adaptor pentru fișierele vechi */
  _source?: 'api' | 'legacy';
}

export interface TicketLeg {
  p_market?: number | null; // probabilitatea pieței fără marjă (pentru miza prudentă)
  prediction_id?: number | string | null;
  match_id: number;
  /** id-ul evenimentului în oferta Superbet (pentru linkuri spre aplicație) */
  sb_event_id?: string | null;
  superbet_url?: string | null;
  kickoff_utc?: string;
  league?: string;
  home: string;
  away: string;
  market: MarketKind;
  line: number | null;
  selection: string;
  label: string;
  odds: number;
  p?: number | null;
  grade?: string | null;
  result?: LegResult;
  score?: string | null;
  /** Câștigată la Superbet prin SuperAvantaj: echipa a condus cu 2 goluri, deși nu a câștigat meciul. */
  sa_saved?: boolean;
  /** Rezultatul l-am pus eu, după Superbet (la noi lipsea sau selecția era anulată). */
  my_result?: boolean;
  /** „1”/„2” în oferta SuperAvantaj: câștigă și la 2 goluri avans. */
  sa?: boolean;
  /** Cât valorează 1 leu pe selecție la prețul corect de acum (betpredict/publish/leg_value.py). */
  q?: number;
  reasons?: string[];
  odds_source?: string | null;
  bookmaker?: string | null;
  closing_odds?: number | null;
  /** Super Cota Superbet pe același rezultat, când plătește mai mult decât cota selecției */
  super_cota?: number | null;
  /** Absenți de scurtă durată (API-Football): gazde / oaspeți. */
  absences?: { home: number; away: number } | null;
  /** Selecția nu mai e în oferta Superbet (blocată sau scoasă). */
  unavailable?: boolean;
  /** Cota Superbet de acum, când s-a mișcat cu 5%+ față de bilet sau a coborât sub 1,40 (iese de la SuperBonus). */
  odds_now?: number | null;
  /** Piața și selecția exact cum apar pe Superbet (selecțiile Stil), pentru biletul precompletat. */
  sb_pick?: { market: string; outcome: string; ref?: string } | null;
  /** Bet Builder: ce bifezi în meci (secțiunea Bet Builder), cu numele de pe Superbet. */
  bb_steps?: string[] | null;
  bb_picks?: Array<{ market: string; outcome: string; ref?: string }> | null;
  is_weakest?: boolean;
  steam?: boolean;
}

export type TicketStatus = 'pending' | 'won' | 'lost' | 'partial' | 'void';

export interface MarketQuote {
  market: string;
  selection: string;
  line?: number | null;
  label: string;
  odds: number | null;
  p: number | null;
  p_adj: number | null;
  p_implied: number | null;
  ev: number | null;
  reason?: string;
}

/** One market per fixture: best positive-EV price, the safest price, or an explicit no-bet. */
export interface MarketPick {
  decision: 'value' | 'safest' | 'no_bet';
  reason: string;
  best_value: MarketQuote | null;
  safest: MarketQuote | null;
}

export interface Ticket {
  id: number | string;
  /** biletul promoției SuperLiga: ora primului meci al etapei */
  round_first?: string;
  kind: string; // acca_safe | acca_50 | acca_100 | acca_500 | pyramid | manual
  /** „Bilet sigur” (cote mici, publicat mereu, poate avea EV negativ) */
  safe?: boolean;
  informational?: boolean;
  /** Explicit publishing state; historical paper records remain unchanged. */
  paper?: boolean;
  experimental?: boolean;
  playable?: boolean;
  /** Se mai poate pune acum pe Superbet și cât plătește, la 1 leu, cu SuperBonus (doar înainte de primul meci). */
  play?: { odds: number; pays: number; pays_was: number; bonus: number; bonus_was: number; missing: number; unread: number; read_at: string | null } | null;
  payout?: number | null;
  /** câte alte bilete active au cel puțin o selecție comună */
  overlap?: number;
  shared_legs?: number;
  variant?: string;
  variant_label?: string;
  created_by?: 'robot' | 'user' | string;
  date?: string;
  created_at?: string;
  /** „generat 10:41”, ora României */
  generated_label?: string;
  is_new?: boolean;
  tier?: string;
  recommended?: boolean;
  superbonus?: number;
  /** „variantă în plus” (al doilea set de bilete mari, se vede doar cu butonul pornit) */
  extra?: boolean;
  test?: boolean;
  one_in_n?: number | null;
  p_market?: number | null;
  market_ev?: number | null;
  stuck_reason?: string;
  /** meciurile fără datele selecției (cornere etc.) nici după 3 zile: selecția e anulată la noi */
  no_data?: number[];
  target_odds?: number | null;
  total_odds: number;
  /** cota la publicare (folosită în statistici); total_odds = cota jucabilă acum (Superbet) */
  total_odds_published?: number;
  repriced?: boolean;
  bucket?: string;
  lottery?: boolean;
  systems?: TicketSystem[];
  /** Stil Supersocial: k-ul variantei sistem recomandate (N−1 din N la biletele lungi). */
  system_pick?: number | null;
  bookmakers?: string[];
  p_ticket?: number | null;
  ev?: number | null;
  /** șansa biletului cu Monte Carlo (incertitudine + factor comun pe ligă/oră), doar afișată; interval 10–90% */
  p_mc?: number | null;
  p_mc_lo?: number | null;
  p_mc_hi?: number | null;
  ev_mc?: number | null;
  status?: TicketStatus;
  settled_legs?: number;
  legs_count?: number;
  effective_odds?: number;
  /** Cota la care s-a plătit de fapt un bilet câștigat cu selecții anulate sau pe jumătate. */
  settled_odds?: number;
  /** cât a plătit la 1 leu, cu SuperBonusul recalculat după selecțiile anulate (doar când diferă de cota scrisă) */
  paid?: number;
  legs: TicketLeg[];
  reasons?: string[];
  stake?: number;
  /** pasul din piramida mea (1 = miza de start); la pașii următori `stake` e suma rulată */
  pyr_step?: number;
  /** miza reală în lei pusă de Alin (de la 18.10) */
  stake_lei?: number;
  /** miză sugerată de Robot, în unități (1u = 1% din bancă), ¼ Kelly plafonat */
  stake_units?: number | null;
  clv?: number | null;
  /** copie a unui bilet al Robotului, marcată „jucat de mine” */
  followed?: boolean;
  played_at?: string;
  /** „L-am jucat altfel”: id-ul biletului aplicației din care vine; `out_legs` = meciurile pe care nu le-am jucat */
  played_as?: string;
  out_legs?: TicketLeg[];
  /** suma primită la închiderea anticipată (cash out), în lei */
  cashout_lei?: number;
  /** pariul opus pus pe ultima selecție: numele lui, cota, miza și, dacă l-am închis mai devreme, suma primită; `leg` = cheia selecției acoperite */
  hedge?: { leg: string; label: string; odds: number; stake: number; cash?: number };
}

export interface TicketsFile {
  schema?: string; date: string; generated_at?: string; targets?: number[];
  tickets: Ticket[]; notes?: string[]; _source?: 'api' | 'robot-local';
}

export interface SoftDrawEvent {
  match_id: number; kickoff_utc: string; day: string | null;
  home: string; away: string; league?: string | null;
  odds: number; median: number; gap: number; superbet_url?: string | null;
  o25?: number | null; bal?: number | null; tier?: 'A'; league_tag?: 'bună' | null;
}

export interface SoftDrawStat { n: number; hit: number; roi: number; avg_odds: number }
export interface SoftDrawLive { n: number; won: number; hit: number | null; roi: number | null; avg_odds?: number | null }

export interface SoftDrawFile {
  schema?: string; generated_at?: string; rule?: string; rule_a?: string; count?: number; count_a?: number;
  events: SoftDrawEvent[];
  live?: { singles: { A: SoftDrawLive }; tickets: { n: number; won: number; roi: number | null } };
  backtest?: {
    source: string; split: string;
    a: { train: SoftDrawStat | null; test: SoftDrawStat | null };
    leagues: Array<SoftDrawStat & { div: string; league: string; tag?: 'bună' | null }>;
    good_test?: SoftDrawStat | null; rest_test?: SoftDrawStat | null; ht_draw?: string;
  } | null;
}

export interface PyramidRules {
  target_odds: number; band: [number, number]; max_legs: number; min_p: number; min_ev: number;
  start_bank: number; withdraw_steps: number[]; withdraw_pct: number;
  target_multiple: number; target_withdraw_pct: number;
}

export interface PyramidHistoryRow {
  date: string; ticket_id?: number | string | null; odds?: number | null; p?: number | null;
  result?: LegResult | 'pending'; status: 'pick' | 'no_bet' | string; label?: string;
}

export interface PyramidBacktest {
  days: number; from?: string; to?: string; win_rate: number | null; avg_p?: number | null; avg_odds?: number | null; avg_legs?: number | null;
  runs: number; avg_steps: number | null; median_steps?: number | null; max_steps: number | null;
  distribution: Array<{ steps: number | string; runs: number }>; reach_probability: Record<string, number>;
  note?: string; reach_cashout?: number | null; cashout_step?: number;
  bank_sim?: { start_bank: number; restarts_cost: number; withdrawn: number; net: number };
}

export interface PyramidState {
  schema?: string; generated_at?: string; date: string;
  rules: PyramidRules;
  today: { status: 'pick' | 'no_bet'; reason?: string; main?: Ticket | null; alternatives?: Ticket[] };
  run?: { id?: number; start_date?: string; status?: string; step?: number; bank?: number; start_bank?: number; withdrawn?: number } | null;
  history: PyramidHistoryRow[];
  runs?: Array<{ id?: number; start_date?: string; end_date?: string; steps?: number; max_bank?: number; withdrawn?: number; status?: string }>;
  reach_probability?: Array<{ step: number; p: number }>;
  record?: { steps: number; run_id?: number | null; since?: string | null };
  track?: string;
  action?: { kind: string; text: string; today?: string; stake?: number | null; step?: number | null; rule?: string; short?: string } | null;
  backtest?: PyramidBacktest | null;
  _source?: 'api' | 'legacy';
}

export interface StatBlock {
  key?: string; name?: string;
  n: number; won: number; lost: number; void?: number; pending?: number; played?: number; played_won?: number; played_lost?: number; played_win_rate?: number | null;
  win_rate: number | null; roi_pct: number | null; profit: number;
  avg_odds?: number | null; avg_p?: number | null; brier?: number | null; logloss?: number | null;
  clv_n?: number; clv_avg?: number | null; clv_beat?: number | null;
}

export interface ClvStat { key?: string; n: number; avg: number | null; beat_rate: number | null; se?: number | null }
export interface ClvDoc {
  help?: string; all: ClvStat; picks: ClvStat; recommended: ClvStat; value: ClvStat;
  by_market: ClvStat[]; by_source: ClvStat[]; tickets: Array<{ kind: string; variant?: string; clv_avg: number | null; clv_n: number }>;
}

export interface WeeklyReport {
  id: string; from: string; to: string; title: string; generated_at?: string;
  blocks: Record<'toate' | 'pick' | 'recomandate' | 'valoare', StatBlock>;
  tickets: Array<{ kind: string; n: number; won: number; lost: number; pending: number; profit: number; roi_pct: number | null; clv_avg: number | null; clv_n: number }>;
  best_markets: StatBlock[]; worst_markets: StatBlock[];
  superbet_share: number | null;
  vs_previous: { roi_pct: [number | null, number | null]; clv_avg: [number | null, number | null] } | null;
  changes: Array<{ type: string; market: string | null; league_id: number | null; before: unknown; after: unknown; why: string | null; run_at: string }>;
  change_counts: Record<string, number>;
  segments: { off: Array<{ key: string; league?: string | null; n: number; n_clv: number; clv_post: number; roi_post: number }>; boost: Array<{ key: string; league?: string | null; n: number; n_clv: number; clv_post: number; roi_post: number }> };
  notify: { id: string; title: string; body: string };
}
export interface WeeklyIndex { latest: WeeklyReport | null; history: Array<{ id: string; from: string; to: string; title: string; pick: Partial<StatBlock>; changes: number }> }

export interface Recommendation { severity: 'info' | 'warn' | 'critical' | string; text: string; evidence?: Record<string, unknown> }

export interface TicketBucket { bucket: string; n: number; won: number; lost: number; pending: number; cost: number; returned: number; profit: number; roi_pct: number | null }
export interface StatsSummary {
  ticket_buckets?: TicketBucket[];
  schema?: string; generated_at?: string; scope?: string;
  overall: StatBlock; picks?: StatBlock; value?: StatBlock; recommended?: StatBlock; robot_version?: string; since?: string;
  by_market: StatBlock[]; by_league: StatBlock[]; by_odds_band: StatBlock[];
  by_grade?: StatBlock[]; by_p_band?: StatBlock[];
  tickets?: Array<{ kind: string; variant?: string; n: number; won: number; lost: number; void?: number; pending?: number; roi_pct: number | null; profit: number }>;
  pyramid?: { days?: number; picks?: number; no_bet?: number; won?: number; lost?: number; win_rate?: number | null; runs?: number; best_step?: number };
  legacy?: { n: number; win_rate: number; roi_pct: number } | null;
  clv?: ClvDoc;
  by_bookmaker?: StatBlock[];
  recommendations: Recommendation[];
  _source?: 'api' | 'legacy';
}

export interface SeriesRow extends StatBlock { key: string }
export interface StatsSeries { rows: SeriesRow[] }

export interface CalibrationMarket {
  key: string; n: number; ece: number | null; healthy?: boolean;
  bins: Array<{ lo: number; hi: number; n: number; p_avg: number; hit_rate: number }>;
}

export interface Learning {
  model?: { version?: string; trained_at?: string; matches?: number; half_life_days?: number };
  walk_forward?: Array<Record<string, number | string>>;
  params?: { excluded_markets?: string[]; blend?: Record<string, Record<string, number>> };
  log?: Array<{ run_at?: string; change_type?: string; market?: string; before?: unknown; after?: unknown; evidence?: Record<string, unknown> }>;
}

export interface Meta {
  generated_at?: string; day?: string; model_version?: string; app_version?: string;
  status?: 'ok' | 'degraded' | 'stale' | string;
  quota?: { effective_remaining?: number; daily_quota?: number; exhausted?: boolean };
  last_steps?: Record<string, string>;
  warnings?: string[];
  _source?: 'api' | 'legacy';
}

/** O selecție din jurnalul de statistici (rând plat, decontat sau nu). */
export interface JournalRow {
  date: string; // zi RO
  match_id: number;
  match: string;
  league: string;
  market: string;
  label: string;
  odds: number;
  p: number | null;
  result: LegResult | 'pending';
  profit: number | null;
  grade?: string | null;
  source?: string;
  score?: string | null;
}

export interface BtMetrics { n: number; logloss: number; brier: number; ece: number }
export interface BtRoi { n: number; roi: number | null; hit: number | null; avg_odds: number | null; se?: number | null }
export interface RobotDoc {
  model_label: string; db_key?: string; engine?: string; stats_since?: string; days_ahead?: number | null;
  model?: { version?: string; trained_at?: string | null; train_to?: string | null; matches?: number; n_train?: number; half_life_days?: number;
    oos?: Record<string, Record<string, number> | number> | null };
  backtest?: { generated_at?: string; history_matches?: number; eval_from?: string; odds_matches?: number; odds_from?: string | null;
    markets: Array<{ key: string; title: string; v1: BtMetrics | null; v2: BtMetrics | null; market: BtMetrics | null; v2_market: BtMetrics | null; roi_rec: BtRoi | null; roi_ev3: BtRoi | null }> } | null;
  thresholds?: Array<{ key: string; min_ev: number | null; source: string; n?: number | null; roi?: number | null; blocked_leagues?: number }>;
  excluded_markets?: string[]; params_updated_at?: string | null;
  walk_forward?: Array<Record<string, number | string>>;
  log?: Array<{ run_at?: string; change_type?: string; market?: string | null; before?: unknown; after?: unknown; evidence?: Record<string, unknown> }>;
  schedule?: { retrain?: string; next_retrain_utc?: string; daily?: string; refresh?: string };
  generated_at?: string;
}

export interface Exposure {
  max_tickets_per_selection: number; tickets: number; selections: number; max_tickets_on_one_selection: number;
  shared_pairs: number; pairs_total: number; independent_tickets: number;
  top: Array<{ prediction_id?: number | string | null; label: string; home: string; away: string; kickoff_utc: string; tickets: number; ticket_ids: Array<number | string>; stake_units: number }>;
}
export interface UpcomingTickets { from: string; to: string; tickets: Ticket[]; exposure: Exposure }

export interface TicketSystem { system: string; k: number; n: number; combos: number; stake_total: number; stake_per_combo: number; ev?: number | null; p_any_return?: number | null;
  table: Array<{ misses: number; prob: number; payout_min: number; payout_avg: number; payout_max: number }> }
export interface BuilderCombo { label: string; legs: string[]; source: 'superbet' | 'model'; p: number; fair_odds: number; min_odds: number; sb_odds?: number | null; ev?: number | null; value?: boolean | null; correlation_lift?: number | null; superbet?: { market: string; outcome: string } | null }
export interface BuilderExtra { key: string; market: string; line?: number | null; selection: string; label: string; p: number; fair_odds: number; sb_odds?: number | null; ev?: number | null }
export interface BuilderMatch { match_id: number; home: string; away: string; kickoff_utc: string; lambda_home?: number; lambda_away?: number; anchor?: string;
  corners?: { mu: number; k?: number; source?: string } | null; superavantaj?: { home_bonus?: number; away_bonus?: number; note?: string } | null;
  extra_markets?: BuilderExtra[]; combos?: BuilderCombo[] }
export interface BuilderDay { schema?: string; date: string; generated_at?: string; experimental?: boolean; rule?: string; matches: BuilderMatch[] }
