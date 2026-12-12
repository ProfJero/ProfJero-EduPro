import Papa from 'papaparse';

/** 1.6 · Questions from a CSV file. The file is read on the device and never uploaded.
 *  Accepts what Excel saves on Windows: comma or semicolon separated, UTF-8 (with or without BOM)
 *  or the older Windows-1252 encoding (so £, é, – and curly quotes come through). */

export const MAX_FILE_BYTES = 1024 * 1024;

export type ImportRow = {
  row: number; type: string; prompt: string; explanation?: string; category?: string; difficulty?: string; marks?: number; tags?: string[];
  options?: { label: string }[]; key: Record<string, unknown>; data?: Record<string, unknown>;
  /** 3.4: sub-strand codes (up to 3), checked against the curriculum before importing. */
  curriculum?: string[];
};
export type RowResult = { row: number; type: string; prompt: string; problems: string[]; payload?: ImportRow };
export type ParsedFile = { rows: RowResult[]; fileProblems: string[]; delimiter: string; encoding: string };

const OPTION_COLS = ['option_a', 'option_b', 'option_c', 'option_d', 'option_e', 'option_f', 'option_g', 'option_h'];
const LETTERS = 'ABCDEFGH';

/** Teacher-friendly names (and the codes) for each type. */
const TYPE_ALIASES: Record<string, string> = {
  'multiple choice': 'multiple_choice', mcq: 'multiple_choice', 'multiple-choice': 'multiple_choice', 'single choice': 'multiple_choice', choice: 'multiple_choice',
  'multiple select': 'multiple_select', 'multi select': 'multiple_select', 'multiple answer': 'multiple_select', 'multiple answers': 'multiple_select', checkbox: 'multiple_select',
  'true/false': 'true_false', 'true or false': 'true_false', 'true false': 'true_false', tf: 'true_false', 't/f': 'true_false',
  'fill in the blank': 'fill_blank', 'fill in the blanks': 'fill_blank', 'fill blank': 'fill_blank', blank: 'fill_blank', gap: 'fill_blank',
  'short answer': 'short_answer', short: 'short_answer',
  essay: 'essay', 'essay / long answer': 'essay', 'long answer': 'essay', theory: 'essay',
  matching: 'matching', match: 'matching',
  ordering: 'ordering', order: 'ordering', sequence: 'ordering',
};
const CODES = ['multiple_choice', 'multiple_select', 'true_false', 'fill_blank', 'short_answer', 'essay', 'matching', 'ordering'];

export function normaliseType(raw: string): string | null {
  const t = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!t) return null;
  if (CODES.includes(t.replace(/ /g, '_'))) return t.replace(/ /g, '_');
  return TYPE_ALIASES[t] ?? null;
}

/** Header cells to our column names: "Option A", "option a", "A" → option_a; "Question text" → question. */
function headerKey(h: string): string {
  const k = h.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (/^option_?[a-h]$/.test(k)) return `option_${k.slice(-1)}`;
  if (/^[a-h]$/.test(k)) return `option_${k}`;
  if (['question', 'question_text', 'prompt', 'text'].includes(k)) return 'question';
  if (['correct', 'correct_answer', 'answer', 'answers', 'key'].includes(k)) return 'correct';
  if (['type', 'question_type'].includes(k)) return 'type';
  if (['mark', 'marks', 'points', 'score'].includes(k)) return 'marks';
  if (['explanation', 'feedback', 'solution'].includes(k)) return 'explanation';
  if (['tag', 'tags'].includes(k)) return 'tags';
  if (['curriculum', 'curriculum_code', 'curriculum_codes', 'sub_strand', 'substrand', 'sub_strand_code'].includes(k)) return 'curriculum';
  return k;
}

/** Bytes → text. UTF-8 when the bytes are valid UTF-8 (Excel's "CSV UTF-8"), otherwise Windows-1252 ("CSV (Comma delimited)"). */
export function decodeCsv(bytes: ArrayBuffer | Uint8Array): { text: string; encoding: string } {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // Excel's "Unicode text" is UTF-16 with a byte-order mark.
  if (u8[0] === 0xff && u8[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(u8.subarray(2)), encoding: 'UTF-16' };
  if (u8[0] === 0xfe && u8[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(u8.subarray(2)), encoding: 'UTF-16' };
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(u8);
    return { text: text.replace(/^\uFEFF/, ''), encoding: 'UTF-8' };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(u8), encoding: 'Windows-1252' };
  }
}

/** The separator is the one used most in the header line, outside quotes (Excel uses ; where the decimal mark is a comma). */
export function detectDelimiter(text: string): string {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const ch of first) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch in counts) counts[ch]++;
  }
  const [best, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return n > 0 ? best : ',';
}

const sid = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`).slice(0, 8);
const splitList = (s: string) => s.split(/[|;]/).map((x) => x.trim()).filter(Boolean);

/** One spreadsheet row → a question for save_question, or the problems in plain English. */
export function convertRow(rec: Record<string, string>, row: number): RowResult {
  const get = (k: string) => (rec[k] ?? '').trim();
  const prompt = get('question');
  const rawType = get('type');
  const type = normaliseType(rawType);
  const problems: string[] = [];
  const out: RowResult = { row, type: type ?? rawType, prompt, problems };
  if (!rawType) problems.push('the type is empty');
  else if (!type) problems.push(`“${rawType}” is not a question type we know`);
  if (!prompt) problems.push('the question is empty');
  else if (prompt.length > 5000) problems.push('the question is longer than 5,000 characters');

  const marksText = get('marks').replace(',', '.');
  const marks = marksText ? Number(marksText) : 1;
  if (marksText && (!Number.isFinite(marks) || marks <= 0 || marks > 1000)) problems.push(`marks “${get('marks')}” must be a number more than 0`);
  const difficulty = get('difficulty').toLowerCase() || 'medium';
  if (!['easy', 'medium', 'hard'].includes(difficulty)) problems.push('difficulty must be easy, medium or hard');
  const tags = splitList(get('tags').replace(/,/g, '|'));
  if (tags.length > 20) problems.push('at most 20 tags');
  const curriculum = [...new Set(get('curriculum').split(/[|;]/).map((x) => x.trim().replace(/\s+/g, ' ')).filter(Boolean))];
  if (curriculum.length > 3) problems.push('at most 3 curriculum codes (separate them with |)');

  const opts = OPTION_COLS.map((c) => get(c));
  const lastFilled = opts.reduce((m, v, i) => (v ? i : m), -1);
  const filled = opts.slice(0, lastFilled + 1);
  const correct = get('correct');
  const payload: ImportRow = { row, type: type ?? '', prompt, explanation: get('explanation') || undefined, category: get('category') || undefined, difficulty, marks: Number.isFinite(marks) ? marks : 1, tags, key: {}, ...(curriculum.length ? { curriculum } : {}) };

  if (type === 'multiple_choice' || type === 'multiple_select' || type === 'true_false') {
    let labels = filled;
    if (type === 'true_false' && !labels.length) labels = ['True', 'False'];
    if (labels.some((l) => !l)) problems.push(`option ${LETTERS[labels.findIndex((l) => !l)]} is empty but a later option is filled`);
    if (labels.length < 2) problems.push('add at least two options');
    let idx: number[] = [];
    if (!correct) problems.push('the correct answer is empty');
    else {
      const parts = splitList(correct.replace(/,/g, '|'));
      for (const p of parts) {
        const letter = p.toUpperCase();
        if (/^[A-H]$/.test(letter)) {
          const i = LETTERS.indexOf(letter);
          if (i >= labels.length || !labels[i]) problems.push(`“${p}” is marked correct but there is no option ${letter}`);
          else idx.push(i);
        } else {
          const i = labels.findIndex((l) => l.toLowerCase() === p.toLowerCase());
          if (i < 0) problems.push(`the correct answer “${p}” is not one of the options`);
          else idx.push(i);
        }
      }
      idx = [...new Set(idx)];
      if (type !== 'multiple_select' && idx.length > 1) problems.push('only one option can be correct (use the type “Multiple select” for several)');
    }
    payload.options = labels.map((label) => ({ label }));
    payload.key = { correct_index: idx };
  } else if (type === 'fill_blank' || type === 'short_answer') {
    const accepted = correct ? correct.split('|').map((x) => x.trim()).filter(Boolean) : [];
    if (type === 'fill_blank' && !accepted.length) problems.push('add at least one accepted answer in “correct” (separate several with |)');
    payload.key = { accepted, case_sensitive: false };
  } else if (type === 'essay') {
    payload.key = {};
  } else if (type === 'matching') {
    const pairs = filled.filter(Boolean).map((cell) => {
      const m = cell.split(/\s*(?:=|->|→)\s*/);
      return m.length === 2 && m[0] && m[1] ? { left: { id: sid(), text: m[0] }, right: { id: sid(), text: m[1] } } : null;
    });
    if (pairs.some((p) => !p)) problems.push('write each pair as “left = right” in the option columns');
    const ok = pairs.filter((p): p is NonNullable<typeof p> => Boolean(p));
    if (ok.length < 2) problems.push('add at least two pairs');
    payload.data = { left: ok.map((p) => p.left), right: ok.map((p) => p.right) };
    payload.key = { pairs: Object.fromEntries(ok.map((p) => [p.left.id, p.right.id])) };
  } else if (type === 'ordering') {
    const items = filled.filter(Boolean).map((text) => ({ id: sid(), text }));
    if (items.length < 2) problems.push('add at least two items, in the correct order, in the option columns');
    payload.data = { items };
    payload.key = { order: items.map((i) => i.id) };
  }
  if (!problems.length && type) out.payload = payload;
  return out;
}

export function parseQuestionCsv(bytes: ArrayBuffer | Uint8Array, maxRows: number): ParsedFile {
  const fileProblems: string[] = [];
  if (bytes.byteLength > MAX_FILE_BYTES) return { rows: [], fileProblems: ['The file is larger than 1 MB.'], delimiter: ',', encoding: '' };
  const { text, encoding } = decodeCsv(bytes);
  const delimiter = detectDelimiter(text);
  const res = Papa.parse<string[]>(text, { delimiter, skipEmptyLines: false });
  const [header, ...records] = res.data;
  if (!header) return { rows: [], fileProblems: ['The file is empty.'], delimiter, encoding };
  const keys = header.map(headerKey);
  for (const need of ['type', 'question']) if (!keys.includes(need)) fileProblems.push(`The first row needs a “${need}” column. Start from the template.`);
  if (fileProblems.length) return { rows: [], fileProblems, delimiter, encoding };
  const rows: RowResult[] = [];
  records.forEach((cells, i) => {
    if (!cells.some((c) => c.trim())) return; // blank line
    const rec: Record<string, string> = {};
    keys.forEach((k, j) => { if (!(k in rec) || !rec[k]) rec[k] = cells[j] ?? ''; });
    rows.push(convertRow(rec, i + 2)); // spreadsheet row number (the header is row 1)
  });
  if (!rows.length) fileProblems.push('The file has no questions under the header row.');
  if (rows.length > maxRows) fileProblems.push(`At most ${maxRows} questions per import; this file has ${rows.length}. Split it into smaller files.`);
  return { rows, fileProblems, delimiter, encoding };
}

/** The template: one worked example per type. Saved with a BOM so Excel opens it as UTF-8.
 *  "curriculum" is optional: sub-strand codes from “Download curriculum codes”, separated by |. */
export const TEMPLATE_ROWS: string[][] = [
  ['type', 'question', 'option_a', 'option_b', 'option_c', 'option_d', 'option_e', 'option_f', 'correct', 'marks', 'explanation', 'difficulty', 'category', 'tags', 'curriculum'],
  ['Multiple choice', 'Which part of the computer carries out instructions?', 'Monitor', 'CPU', 'Keyboard', 'Printer', '', '', 'B', '1', 'The CPU fetches, decodes and executes instructions.', 'easy', 'Hardware', 'cpu|hardware', ''],
  ['Multiple select', 'Which of these are input devices? Tick all that apply.', 'Mouse', 'Speaker', 'Scanner', 'Projector', '', '', 'A;C', '2', '', 'medium', 'Hardware', '', ''],
  ['True/false', 'RAM keeps its contents when the power is switched off.', '', '', '', '', '', '', 'False', '1', 'RAM is volatile; storage such as an SSD keeps data.', 'easy', 'Memory', '', ''],
  ['Fill in the blank', '1 byte is made up of ___ bits.', '', '', '', '', '', '', '8|eight', '1', '', 'easy', 'Data', '', ''],
  ['Short answer', 'Name one example of system software.', '', '', '', '', '', '', 'Windows|Linux|macOS|Android', '2', 'Answers not listed go to your marking queue.', 'medium', 'Software', '', ''],
  ['Essay', 'Explain, with an example, how a computer network helps a school.', '', '', '', '', '', '', '', '5', '', 'hard', 'Networks', '', ''],
  ['Matching', 'Match each unit to its size.', 'Kilobyte = 1,024 bytes', 'Megabyte = 1,024 KB', 'Gigabyte = 1,024 MB', '', '', '', '', '3', '', 'medium', 'Data', '', ''],
  ['Ordering', 'Put the stages of the machine cycle in order.', 'Fetch', 'Decode', 'Execute', 'Store', '', '', '', '2', '', 'medium', 'CPU', '', ''],
];

export function templateCsv(): string {
  const esc = (s: string) => (/[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return '\uFEFF' + TEMPLATE_ROWS.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

/** 3.4: every curriculum code used in the file, for one check against the curriculum. */
export function curriculumCodes(rows: RowResult[]): string[] {
  return [...new Set(rows.flatMap((r) => r.payload?.curriculum ?? []))];
}

/** Adds a problem to each row whose code is unknown or used by more than one curriculum, or when tags are off. */
export function checkCurriculum(rows: RowResult[], found: { code: string; matches: number }[] | null, tagsOn: boolean): RowResult[] {
  const by = new Map((found ?? []).map((f) => [f.code.toLowerCase(), f.matches]));
  return rows.map((r) => {
    const codes = r.payload?.curriculum ?? [];
    if (!codes.length) return r;
    const problems: string[] = [];
    if (!tagsOn) problems.push('curriculum tags are not switched on yet: leave the curriculum column empty');
    else for (const c of codes) {
      const n = by.get(c.toLowerCase()) ?? 0;
      if (n === 0) problems.push(`curriculum code “${c}” was not found (download the codes for your subject)`);
      else if (n > 1) problems.push(`curriculum code “${c}” is used in more than one curriculum`);
    }
    return problems.length ? { ...r, problems: [...r.problems, ...problems], payload: undefined } : r;
  });
}
