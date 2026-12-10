/**
 * Arabic doctor name → English variant resolver.
 *
 * When a WhatsApp patient types an Arabic name like "عمر", make.com forwards
 * it here and we produce the English forms likely stored in the DB ("omar",
 * "umar") so we can build an ILIKE query against firstName/lastName.
 *
 * Strategy:
 *  1. Strip Arabic diacritics (harakat).
 *  2. Check the curated name dictionary for exact matches.
 *  3. Fall back to character-level transliteration; for words starting with ع
 *     (ayn) also emit variants with common leading vowels (o/a/u) because
 *     Western spellings of those names always insert a vowel.
 */

function stripDiacritics(text: string): string {
  // Remove harakat (U+064B–U+065F) and tatweel (U+0640) / superscript alef (U+0670)
  return text.replace(/[ً-ٟـٰ]/g, "");
}

// Curated map: Arabic word → common English spellings used in UAE/Arab medical context.
// Keys must be diacritic-free.
const NAME_DICT: Record<string, string[]> = {
  "عمر":        ["omar", "umar"],
  "عمرو":       ["amr", "amro"],
  "علي":        ["ali"],
  "محمد":       ["mohammed", "muhammad", "mohamad", "mohamed"],
  "أحمد":       ["ahmed", "ahmad"],
  "احمد":       ["ahmed", "ahmad"],
  "عبدالله":    ["abdullah", "abdallah"],
  "عبدالرحمن":  ["abdulrahman", "abdelrahman"],
  "عبدالعزيز":  ["abdulaziz"],
  "عبدالكريم":  ["abdulkarim"],
  "عبد":        ["abd"],
  "حسن":        ["hassan", "hasan"],
  "خالد":       ["khaled", "khalid"],
  "يوسف":       ["yousef", "yusuf"],
  "سعد":        ["saad"],
  "وليد":       ["walid"],
  "ماجد":       ["majed", "majid"],
  "كريم":       ["karim"],
  "سامي":       ["sami"],
  "حسام":       ["hussam", "hossam"],
  "باسل":       ["basel", "basil"],
  "فيصل":       ["faisal", "faysal"],
  "جمال":       ["jamal", "gamal"],
  "نادر":       ["nader"],
  "طارق":       ["tarek", "tariq"],
  "هشام":       ["hisham"],
  "راشد":       ["rashed", "rashid"],
  "منصور":      ["mansour", "mansur"],
  "غسان":       ["ghassan"],
  "زياد":       ["ziad"],
  "إبراهيم":    ["ibrahim"],
  "ابراهيم":    ["ibrahim"],
  "إسماعيل":    ["ismail"],
  "اسماعيل":    ["ismail"],
  "صالح":       ["saleh", "salih"],
  "عادل":       ["adel", "adil"],
  "أسامة":      ["osama", "usama"],
  "بلال":       ["bilal"],
  "نبيل":       ["nabil"],
  "رامي":       ["rami"],
  "وائل":       ["wael"],
  "محمود":      ["mahmoud", "mahmood"],
  "مصطفى":      ["mustafa", "mostafa"],
  "مصطفي":      ["mustafa", "mostafa"],
  "مهند":       ["muhannad", "mohannad"],
  "أيمن":       ["ayman"],
  "بسام":       ["bassam"],
  "رضا":        ["reza", "reda"],
  "صلاح":       ["salah"],
  "عثمان":      ["othman", "osman"],
  "حمزة":       ["hamza"],
  "زكريا":      ["zakaria"],
  "يحيى":       ["yahya"],
  "عيسى":       ["isa", "eisa"],
  "موسى":       ["mousa", "musa"],
  "لؤي":        ["louay", "luay"],
  "نور":        ["nour", "nur"],
  "نورة":       ["noura"],
  "سارة":       ["sara", "sarah"],
  "فاطمة":      ["fatima"],
  "مريم":       ["maryam", "mariam"],
  "زينب":       ["zainab", "zeynab"],
  "منى":        ["mona", "muna"],
  "ليلى":       ["leila", "layla"],
  "هند":        ["hind"],
  "ريم":        ["reem"],
  "شيماء":      ["shaimaa"],
  "أميرة":      ["amira"],
  "دينا":       ["dina"],
  "رنا":        ["rana"],
  "لارا":       ["lara"],
  "أسيل":       ["aseel"],
};

// Arabic stop words to discard before name extraction (e.g. "الطبيب عمر" → ["عمر"])
const STOP_WORDS = new Set([
  "الطبيب", "الدكتور", "الدكتورة", "دكتور", "دكتورة", "د",
  "هل", "هو", "هي", "في", "من", "على", "إلى", "متاح", "متاحة", "حر", "فارغ",
]);

// Character-level fallback transliteration table
const CHAR_MAP: Record<string, string> = {
  "ا": "a",  // ا
  "ب": "b",  // ب
  "ت": "t",  // ت
  "ث": "th", // ث
  "ج": "j",  // ج
  "ح": "h",  // ح
  "خ": "kh", // خ
  "د": "d",  // د
  "ذ": "dh", // ذ
  "ر": "r",  // ر
  "ز": "z",  // ز
  "س": "s",  // س
  "ش": "sh", // ش
  "ص": "s",  // ص
  "ض": "d",  // ض
  "ط": "t",  // ط
  "ظ": "z",  // ظ
  "ع": "",   // ع → empty; handled specially below
  "غ": "gh", // غ
  "ف": "f",  // ف
  "ق": "q",  // ق
  "ك": "k",  // ك
  "ل": "l",  // ل
  "م": "m",  // م
  "ن": "n",  // ن
  "ه": "h",  // ه
  "و": "w",  // و
  "ي": "y",  // ي
  "ى": "a",  // ى
  "ة": "a",  // ة
  "أ": "a",  // أ
  "إ": "i",  // إ
  "آ": "a",  // آ
  "ئ": "i",  // ئ
  "ؤ": "u",  // ؤ
  "ء": "",   // ء
};

function transliterate(word: string): string {
  let out = "";
  for (const ch of word) {
    const mapped = CHAR_MAP[ch];
    out += mapped !== undefined ? mapped : ch;
  }
  return out;
}

/**
 * Resolve an Arabic word (a single name, diacritics already stripped)
 * to a list of lowercase English variants.
 */
function resolveWord(word: string): string[] {
  // Exact dictionary lookup first
  if (NAME_DICT[word]) return NAME_DICT[word];

  // Character transliteration fallback
  const latin = transliterate(word);
  const variants: string[] = [];
  if (latin.length >= 2) variants.push(latin);

  // Words beginning with ع (ayn, U+0639) lose the character but Western
  // spellings insert an O/A/U prefix.  Emit all three to maximise matches.
  if (word[0] === "ع") {
    const rest = transliterate(word.slice(1));
    if (rest.length >= 2) {
      variants.push("o" + rest, "a" + rest, "u" + rest);
    }
  }

  return [...new Set(variants)];
}

/**
 * Given any Arabic text (may include titles / stop-words), return all English
 * variants that should be searched with ILIKE against firstName / lastName.
 *
 * @example
 *   resolveArabicDoctorName("الطبيب عمر")  // → ["omar", "umar"]
 *   resolveArabicDoctorName("محمد خالد")    // → ["mohammed","muhammad","mohamad","mohamed","khaled","khalid"]
 */
export function resolveArabicDoctorName(input: string): string[] {
  const stripped = stripDiacritics(input.trim());

  const words = stripped
    .split(/[\s ‌‍]+/)
    .map(w => w.replace(/^[ال]+/, "")) // strip definite article ال
    .filter(w => w.length > 0 && /[؀-ۿ]/.test(w) && !STOP_WORDS.has(w));

  if (words.length === 0) return [];

  const all = new Set<string>();
  for (const word of words) {
    for (const v of resolveWord(word)) all.add(v);
  }
  return [...all];
}

/** True if the string contains Arabic characters */
export function containsArabic(text: string): boolean {
  return /[؀-ۿ]/.test(text);
}
