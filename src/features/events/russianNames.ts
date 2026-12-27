const MANUAL_GUEST_SUFFIX_RE = / \(\+1(?: #[2-9]\d*)?\)$/;

// Common Russian/English masculine names whose accusative/genitive ends in -а/-я
// (distinct from feminine nominative names ending in -а/-я like Алина, Анна, Мария).
const MASCULINE_OBLIQUE_TO_NOMINATIVE: Record<string, string> = {
  александра: 'Александр',
  александру: 'Александр',
  алекса: 'Алекс',
  алексея: 'Алексей',
  алексею: 'Алексей',
  анатолия: 'Анатолий',
  андрея: 'Андрей',
  андрею: 'Андрей',
  антона: 'Антон',
  аркадия: 'Аркадий',
  арсена: 'Арсен',
  арсения: 'Арсений',
  артема: 'Артем',
  артёма: 'Артём',
  артура: 'Артур',
  богдана: 'Богдан',
  бориса: 'Борис',
  вадима: 'Вадим',
  валентина: 'Валентин',
  валерия: 'Валерий',
  василия: 'Василий',
  виктора: 'Виктор',
  виталия: 'Виталий',
  владимира: 'Владимир',
  владислава: 'Владислав',
  влада: 'Влад',
  всеволода: 'Всеволод',
  вячеслава: 'Вячеслав',
  геннадия: 'Геннадий',
  георгия: 'Георгий',
  глеба: 'Глеб',
  григория: 'Григорий',
  давида: 'Давид',
  даниила: 'Даниил',
  данила: 'Данил',
  данилу: 'Данила',
  данилы: 'Данила',
  даню: 'Даня',
  дани: 'Даня',
  дениса: 'Денис',
  джона: 'Джон',
  джорджа: 'Джордж',
  джорджу: 'Джордж',
  джорджем: 'Джордж',
  джека: 'Джек',
  джейсона: 'Джейсон',
  веспера: 'Веспер',
  весперу: 'Веспер',
  веспером: 'Веспер',
  алину: 'Алина',
  алины: 'Алина',
  алине: 'Алина',
  алиной: 'Алина',
  анну: 'Анна',
  анны: 'Анна',
  анне: 'Анна',
  максиму: 'Максим',
  максимом: 'Максим',
  диму: 'Дима',
  димы: 'Дима',
  дмитрия: 'Дмитрий',
  евгения: 'Евгений',
  егора: 'Егор',
  женю: 'Женя',
  жени: 'Женя',
  ивана: 'Иван',
  игоря: 'Игорь',
  илью: 'Илья',
  ильи: 'Илья',
  кирилла: 'Кирилл',
  колю: 'Коля',
  коли: 'Коля',
  константина: 'Константин',
  лешу: 'Лёша',
  леши: 'Лёша',
  лёшу: 'Лёша',
  лёши: 'Лёша',
  льва: 'Лев',
  майка: 'Майк',
  майкла: 'Майкл',
  макса: 'Макс',
  максима: 'Максим',
  марка: 'Марк',
  матвея: 'Матвей',
  михаила: 'Михаил',
  мишу: 'Миша',
  миши: 'Миша',
  назара: 'Назар',
  ника: 'Ник',
  никиту: 'Никита',
  никиты: 'Никита',
  николая: 'Николай',
  олега: 'Олег',
  павла: 'Павел',
  пашу: 'Паша',
  паши: 'Паша',
  петра: 'Пётр',
  романа: 'Роман',
  рому: 'Рома',
  ромы: 'Рома',
  ростислава: 'Ростислав',
  руслана: 'Руслан',
  сашу: 'Саша',
  саши: 'Саша',
  семена: 'Семен',
  семёна: 'Семён',
  сергея: 'Сергей',
  сережу: 'Серёжа',
  сережи: 'Серёжа',
  серёжу: 'Серёжа',
  серёжи: 'Серёжа',
  станислава: 'Станислав',
  стаса: 'Стас',
  степана: 'Степан',
  тимофея: 'Тимофей',
  тимура: 'Тимур',
  федора: 'Федор',
  фёдора: 'Фёдор',
  филиппа: 'Филипп',
  эдуарда: 'Эдуард',
  юрия: 'Юрий',
  юру: 'Юра',
  юры: 'Юра',
  ярослава: 'Ярослав',
  вову: 'Вова',
  вовы: 'Вова',
};

const BILINGUAL_EQUIVALENCE_GROUPS: readonly (readonly string[])[] = [
  [
    'george',
    'georgi',
    'georgiy',
    'georgy',
    'dzhordzh',
    'georgii',
    'георгий',
    'джордж',
    'гоша',
    'жора',
  ],
  ['alina', 'алина'],
  ['anna', 'anya', 'анна', 'аня'],
  ['alex', 'alexander', 'aleksandr', 'sasha', 'алекс', 'александр', 'саша'],
  ['alexey', 'aleksey', 'alexei', 'aleksei', 'алексей', 'леша', 'лёша'],
  ['andrew', 'andrey', 'andrei', 'эндрю', 'андрей'],
  ['anton', 'антон'],
  ['artem', 'artyom', 'артем', 'артём'],
  ['dmitry', 'dmitri', 'dmitriy', 'dima', 'дмитрий', 'дима'],
  ['denis', 'dennis', 'денис'],
  ['elena', 'helen', 'lena', 'елена', 'лена'],
  ['evgeny', 'evgeniy', 'eugene', 'zhenya', 'евгений', 'женя'],
  ['igor', 'игорь'],
  ['ilya', 'ilia', 'илья'],
  ['ivan', 'vanya', 'иван', 'ваня'],
  ['kate', 'katya', 'ekaterina', 'katherine', 'catherine', 'кейт', 'катя', 'екатерина'],
  ['kirill', 'cyril', 'кирилл'],
  ['maria', 'masha', 'mary', 'мария', 'маша'],
  ['max', 'maxim', 'maksim', 'макс', 'максим'],
  ['michael', 'mike', 'mikhail', 'misha', 'майкл', 'майк', 'михаил', 'миша'],
  ['natalia', 'natalya', 'natasha', 'наталья', 'наталия', 'наташа'],
  ['nick', 'nicholas', 'nikolay', 'nikolai', 'kolya', 'ник', 'николай', 'коля'],
  ['nikita', 'никита'],
  ['oleg', 'олег'],
  ['olga', 'olya', 'ольга', 'оля'],
  ['pavel', 'paul', 'pasha', 'павел', 'паша'],
  ['roman', 'roma', 'роман', 'рома'],
  ['sergey', 'sergei', 'serge', 'сергей'],
  ['sophia', 'sofia', 'sofya', 'sonya', 'софия', 'софья', 'соня'],
  ['tatiana', 'tatyana', 'tanya', 'татьяна', 'таня'],
  ['victoria', 'vika', 'виктория', 'вика'],
  ['vladimir', 'vova', 'владимир', 'вова'],
  ['yuri', 'yury', 'yuriy', 'юрий', 'юра'],
  ['julia', 'yulia', 'yulya', 'юлия', 'юля'],
  ['anastasia', 'nastya', 'анастасия', 'настя'],
  ['daria', 'darya', 'dasha', 'дарья', 'даша'],
  ['john', 'джон'],
  ['jack', 'джек'],
  ['david', 'давид', 'дэвид'],
  ['daniel', 'dan', 'даниил', 'данил', 'дэниел'],
  ['chris', 'крис'],
  ['vesper', 'веспер'],
];

const CYRILLIC_TO_LATIN: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'shch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

const EQUIVALENCE_CANONICAL = new Map<string, string>();

for (const group of BILINGUAL_EQUIVALENCE_GROUPS) {
  const canonical = group[0];

  for (const member of group) {
    EQUIVALENCE_CANONICAL.set(member, canonical);
    EQUIVALENCE_CANONICAL.set(transliterateToLatin(member), canonical);
  }
}

function matchCase(original: string, normalized: string): string {
  if (!original || !normalized) {
    return normalized;
  }

  if (original === original.toLocaleUpperCase('ru-RU')) {
    return normalized.toLocaleUpperCase('ru-RU');
  }

  const firstOriginal = original.charAt(0);

  if (firstOriginal === firstOriginal.toLocaleUpperCase('ru-RU')) {
    return normalized.charAt(0).toLocaleUpperCase('ru-RU') + normalized.slice(1);
  }

  // Capitalize standalone lowercase Russian personal names (e.g. "добавь алину" -> "Алина").
  return normalized.charAt(0).toLocaleUpperCase('ru-RU') + normalized.slice(1);
}

function normalizeRussianWordToNominative(word: string): string {
  const lower = word.toLocaleLowerCase('ru-RU');

  if (!/^[а-яё-]+$/u.test(lower) || lower.length < 3) {
    return word;
  }

  const direct = MASCULINE_OBLIQUE_TO_NOMINATIVE[lower];

  if (direct) {
    return matchCase(word, direct);
  }

  // Feminine/common accusative endings: -ию -> -ия (Марию -> Мария), -ью -> -ья (Софью -> Софья, Илью -> Илья)
  if (lower.endsWith('ию') && lower.length >= 4) {
    return matchCase(word, `${lower.slice(0, -2)}ия`);
  }

  if (lower.endsWith('ью') && lower.length >= 4) {
    return matchCase(word, `${lower.slice(0, -2)}ья`);
  }

  // -у -> -а (Алину -> Алина, Анну -> Анна, Яну -> Яна, Иру -> Ира, Машу -> Маша)
  if (lower.endsWith('у') && lower.length >= 3 && /[бвгджзклмнпрстфхцчшщ]у$/u.test(lower)) {
    return matchCase(word, `${lower.slice(0, -1)}а`);
  }

  // -ю -> -я (Олю -> Оля, Аню -> Аня, Юлю -> Юля, Катю -> Катя, Настю -> Настя, Женю -> Женя)
  if (lower.endsWith('ю') && lower.length >= 3 && /[бвгджзклмнпрстфхцчшщ]ю$/u.test(lower)) {
    return matchCase(word, `${lower.slice(0, -1)}я`);
  }

  return word;
}

export function normalizeRussianNameToNominative(raw: string): string {
  const trimmed = raw.replace(/\s+/g, ' ').trim();

  if (!trimmed) {
    return trimmed;
  }

  return trimmed
    .split(' ')
    .map((token) => normalizeRussianWordToNominative(token))
    .join(' ');
}

export function transliterateToLatin(input: string): string {
  const lower = input.toLocaleLowerCase('ru-RU').replace(/ё/g, 'е');
  let out = '';

  for (let i = 0; i < lower.length; i++) {
    const ch = lower[i];

    if (ch === 'д' && lower[i + 1] === 'ж') {
      out += 'j';
      i++;
      continue;
    }

    if (ch === 'к' && lower[i + 1] === 'с') {
      out += 'x';
      i++;
      continue;
    }

    out += CYRILLIC_TO_LATIN[ch] ?? ch;
  }

  return out;
}

function phoneticKey(token: string): string {
  const lower = token.toLocaleLowerCase('ru-RU').trim();

  if (!lower) {
    return '';
  }

  const nominative = normalizeRussianWordToNominative(lower).toLocaleLowerCase('ru-RU');

  const eq =
    EQUIVALENCE_CANONICAL.get(lower) ??
    EQUIVALENCE_CANONICAL.get(nominative) ??
    EQUIVALENCE_CANONICAL.get(transliterateToLatin(nominative));

  if (eq) {
    return eq;
  }

  // Strip common Russian oblique endings on unknown names (genitive/dative/accusative/instrumental) for matching.
  let base = nominative;

  if (/^[а-яё]{4,}$/u.test(base)) {
    base = base.replace(/(?:ой|ей|ом|ем|ов|ев|ам|ям|ах|ях|у|ю|ы|и|е|а|я)$/u, '');
  }

  const latin = transliterateToLatin(base)
    .replace(/[^a-z0-9]/g, '')
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/w/g, 'v')
    .replace(/q/g, 'k')
    .replace(/ge$/g, 'j')
    .replace(/g(?=[eiy])/g, 'j')
    .replace(/e$/g, '')
    .replace(/([a-z])\1+/g, '$1');

  return latin || transliterateToLatin(lower).replace(/[^a-z0-9]/g, '');
}

function levenshtein(a: string, b: string): number {
  if (a === b) {
    return 0;
  }

  if (!a.length) {
    return b.length;
  }

  if (!b.length) {
    return a.length;
  }

  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array<number>(b.length + 1);

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;

    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;

      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }

    for (let j = 0; j <= b.length; j++) {
      prev[j] = curr[j];
    }
  }

  return prev[b.length];
}

function extractWordTokens(text: string): string[] {
  return (text.match(/[\p{L}\p{N}_-]+/gu) ?? []).filter((token) => token.length > 0);
}

function tokensEquivalent(a: string, b: string): boolean {
  const aLower = a.toLocaleLowerCase('ru-RU');
  const bLower = b.toLocaleLowerCase('ru-RU');

  if (aLower === bLower) {
    return true;
  }

  const aNom = normalizeRussianWordToNominative(aLower).toLocaleLowerCase('ru-RU');
  const bNom = normalizeRussianWordToNominative(bLower).toLocaleLowerCase('ru-RU');

  if (aNom === bNom) {
    return true;
  }

  const aKey = phoneticKey(aLower);
  const bKey = phoneticKey(bLower);

  if (aKey && bKey && aKey === bKey) {
    return true;
  }

  // Short 3-letter Russian feminine inflections (e.g. Оли/Олю/Оле <-> Оля, Ани <-> Аня, Иры <-> Ира, Яны <-> Яна)
  if (
    /^[а-яё]{3}$/u.test(aLower) &&
    /^[а-яё]{3}$/u.test(bLower) &&
    aLower.slice(0, 2) === bLower.slice(0, 2) &&
    /[аяуюеиы]$/u.test(aLower) &&
    /[аяуюеиы]$/u.test(bLower)
  ) {
    return true;
  }

  // Stem match for inflected Russian words (e.g. Алину / Алины / Алине / Алина)
  if (/^[а-яё]{4,}$/u.test(aLower) && /^[а-яё]{4,}$/u.test(bLower)) {
    const minLen = Math.min(aLower.length, bLower.length);

    if (Math.abs(aLower.length - bLower.length) <= 2) {
      const prefixLen = Math.max(3, minLen - 1);

      if (aLower.slice(0, prefixLen) === bLower.slice(0, prefixLen)) {
        return true;
      }
    }
  }

  // Controlled phonetic edit distance for transliteration variants (e.g. Джордж <-> George, Веспер <-> Vesper)
  if (aKey.length >= 4 && bKey.length >= 4) {
    const maxDist = Math.min(aKey.length, bKey.length) >= 7 ? 2 : 1;

    if (levenshtein(aKey, bKey) <= maxDist) {
      return true;
    }
  }

  return false;
}

export function isNameGroundedInRequest(candidateName: string, request: string): boolean {
  const trimmed = candidateName.trim();

  if (!trimmed) {
    return false;
  }

  const lowerReq = request.toLocaleLowerCase('ru-RU');
  const lowerCand = trimmed.toLocaleLowerCase('ru-RU');

  if (lowerReq.includes(lowerCand)) {
    return true;
  }

  const candidateTokens = extractWordTokens(trimmed);
  const requestTokens = extractWordTokens(request);

  if (!candidateTokens.length || !requestTokens.length) {
    return false;
  }

  return candidateTokens.every((candToken) =>
    requestTokens.some((reqToken) => tokensEquivalent(candToken, reqToken)),
  );
}

export function matchAttendeeByName<
  T extends {
    name: string;
    user_id?: string | null;
    guest_of_user_id?: string | null;
    aliases?: readonly string[];
  },
>(rows: readonly T[], query: string): T[] {
  const needle = query.trim();

  if (!needle) {
    return [];
  }

  const normalizedNeedle = needle.startsWith('@') ? needle.slice(1).trim() : needle;

  if (!normalizedNeedle) {
    return [];
  }

  const queryTargetsGuest = MANUAL_GUEST_SUFFIX_RE.test(needle) || /\(\+1/i.test(needle);

  const primaryRows = queryTargetsGuest
    ? [...rows]
    : rows.filter(
        (row) =>
          !row.guest_of_user_id &&
          !(
            (row.user_id === null || row.user_id === undefined) &&
            MANUAL_GUEST_SUFFIX_RE.test(row.name)
          ),
      );

  const pool = primaryRows.length ? primaryRows : [...rows];

  const rowCandidates = (row: T): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();

    for (const raw of [row.name, ...(row.aliases ?? [])]) {
      const cleaned = raw?.trim();

      if (!cleaned) {
        continue;
      }

      const stripped = cleaned.startsWith('@') ? cleaned.slice(1).trim() : cleaned;

      if (stripped && !seen.has(stripped)) {
        seen.add(stripped);
        out.push(stripped);
      }
    }

    return out;
  };

  // Tier 1: Exact match
  const exact = pool.filter((row) =>
    rowCandidates(row).some((candidate) => candidate === needle || candidate === normalizedNeedle),
  );

  if (exact.length > 0) {
    return exact;
  }

  // Tier 2: Case-insensitive match
  const lowerNeedle = normalizedNeedle.toLocaleLowerCase('ru-RU');

  const caseMatches = pool.filter((row) =>
    rowCandidates(row).some((candidate) => candidate.toLocaleLowerCase('ru-RU') === lowerNeedle),
  );

  if (caseMatches.length > 0) {
    return caseMatches;
  }

  // Tier 3: Normalized Russian nominative match
  const nomNeedle = normalizeRussianNameToNominative(normalizedNeedle).toLocaleLowerCase('ru-RU');

  const nomMatches = pool.filter((row) =>
    rowCandidates(row).some(
      (candidate) =>
        normalizeRussianNameToNominative(candidate).toLocaleLowerCase('ru-RU') === nomNeedle,
    ),
  );

  if (nomMatches.length > 0) {
    return nomMatches;
  }

  // Tier 4: Phonetic / transliteration / bilingual equivalence / inflected token match
  const needleTokens = extractWordTokens(normalizedNeedle);

  if (!needleTokens.length) {
    return [];
  }

  const exactTokenCountMatches = pool.filter((row) =>
    rowCandidates(row).some((candidate) => {
      const rowTokens = extractWordTokens(candidate);

      return (
        rowTokens.length === needleTokens.length &&
        needleTokens.every((nt, idx) => tokensEquivalent(nt, rowTokens[idx]))
      );
    }),
  );

  if (exactTokenCountMatches.length > 0) {
    return exactTokenCountMatches;
  }

  // Tier 5: First-name / partial token match (e.g. "удали джорджа" matching "George Naifonov")
  const subsetMatches = pool.filter((row) =>
    rowCandidates(row).some((candidate) => {
      const rowTokens = extractWordTokens(candidate);

      return needleTokens.every((nt) => rowTokens.some((rt) => tokensEquivalent(nt, rt)));
    }),
  );

  return subsetMatches;
}
