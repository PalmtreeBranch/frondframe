/**
 * Languages a set can be translated into, with the folder names both stores
 * expect. `null` means the store has no listing in that language.
 *
 * App Store: developer.apple.com, "App Store localizations" (50 locales).
 * Google Play: Play Console language codes, as used by its publishing API.
 * Both checked on 22 December 2026.
 */

export type Locale = {
  /** Stable key, saved in projects. */
  name: string;
  native: string;
  /** BCP 47, for the lang attribute. */
  tag: string;
  appStore: string | null;
  googlePlay: string | null;
  rtl?: boolean;
  /** Fallback font for scripts that display fonts do not cover. */
  font?: string;
};

const locale = (
  name: string,
  native: string,
  tag: string,
  appStore: string | null,
  googlePlay: string | null,
  extra: Pick<Locale, "rtl" | "font"> = {}
): Locale => ({ name, native, tag, appStore, googlePlay, ...extra });

const LATIN = { font: "Noto Sans" };

export const LOCALES: readonly Locale[] = [
  locale("English (UK)", "English (UK)", "en-GB", "en-GB", "en-GB"),
  locale("Spanish", "Español (España)", "es-ES", "es-ES", "es-ES"),
  locale("Spanish (Latin America)", "Español (Latinoamérica)", "es-419", "es-MX", "es-419"),
  locale("French", "Français", "fr-FR", "fr-FR", "fr-FR"),
  locale("French (Canada)", "Français (Canada)", "fr-CA", "fr-CA", "fr-CA"),
  locale("German", "Deutsch", "de-DE", "de-DE", "de-DE"),
  locale("Italian", "Italiano", "it", "it", "it-IT"),
  locale("Portuguese (Brazil)", "Português (Brasil)", "pt-BR", "pt-BR", "pt-BR"),
  locale("Portuguese (Portugal)", "Português (Portugal)", "pt-PT", "pt-PT", "pt-PT"),
  locale("Japanese", "日本語", "ja", "ja", "ja-JP", { font: "Noto Sans JP" }),
  locale("Korean", "한국어", "ko", "ko", "ko-KR", { font: "Noto Sans KR" }),
  locale("Simplified Chinese", "简体中文", "zh-Hans", "zh-Hans", "zh-CN", { font: "Noto Sans SC" }),
  locale("Traditional Chinese", "繁體中文", "zh-Hant", "zh-Hant", "zh-TW", { font: "Noto Sans TC" }),
  locale("Arabic", "العربية", "ar", "ar-SA", "ar", { rtl: true, font: "Noto Sans Arabic" }),
  locale("Hindi", "हिन्दी", "hi", "hi", "hi-IN", { font: "Noto Sans Devanagari" }),
  locale("Russian", "Русский", "ru", "ru", "ru-RU", LATIN),
  locale("Dutch", "Nederlands", "nl", "nl-NL", "nl-NL"),
  locale("Swedish", "Svenska", "sv", "sv", "sv-SE"),
  locale("Norwegian", "Norsk", "no", "no", "no-NO"),
  locale("Danish", "Dansk", "da", "da", "da-DK"),
  locale("Finnish", "Suomi", "fi", "fi", "fi-FI"),
  locale("Polish", "Polski", "pl", "pl", "pl-PL", LATIN),
  locale("Czech", "Čeština", "cs", "cs", "cs-CZ", LATIN),
  locale("Slovak", "Slovenčina", "sk", "sk", "sk", LATIN),
  locale("Hungarian", "Magyar", "hu", "hu", "hu-HU", LATIN),
  locale("Romanian", "Română", "ro", "ro", "ro", LATIN),
  locale("Bulgarian", "Български", "bg", null, "bg", LATIN),
  locale("Croatian", "Hrvatski", "hr", "hr", "hr", LATIN),
  locale("Serbian", "Српски", "sr", null, "sr", LATIN),
  locale("Slovenian", "Slovenščina", "sl", "sl-SI", "sl", LATIN),
  locale("Greek", "Ελληνικά", "el", "el", "el-GR", LATIN),
  locale("Turkish", "Türkçe", "tr", "tr", "tr-TR", LATIN),
  locale("Hebrew", "עברית", "he", "he", "iw-IL", { rtl: true, font: "Noto Sans Hebrew" }),
  locale("Thai", "ไทย", "th", "th", "th", { font: "Noto Sans Thai" }),
  locale("Vietnamese", "Tiếng Việt", "vi", "vi", "vi", LATIN),
  locale("Indonesian", "Bahasa Indonesia", "id", "id", "id"),
  locale("Malay", "Bahasa Melayu", "ms", "ms", "ms-MY"),
  locale("Filipino", "Filipino", "fil", null, "fil"),
  locale("Ukrainian", "Українська", "uk", "uk", "uk", LATIN),
  locale("Bengali", "বাংলা", "bn", "bn-BD", "bn-BD", { font: "Noto Sans Bengali" }),
  locale("Tamil", "தமிழ்", "ta", "ta-IN", "ta-IN", { font: "Noto Sans Tamil" }),
  locale("Telugu", "తెలుగు", "te", "te-IN", "te-IN", { font: "Noto Sans Telugu" }),
  locale("Kannada", "ಕನ್ನಡ", "kn", "kn-IN", "kn-IN", { font: "Noto Sans Kannada" }),
  locale("Malayalam", "മലയാളം", "ml", "ml-IN", "ml-IN", { font: "Noto Sans Malayalam" }),
  locale("Marathi", "मराठी", "mr", "mr-IN", "mr-IN", { font: "Noto Sans Devanagari" }),
  locale("Gujarati", "ગુજરાતી", "gu", "gu-IN", null, { font: "Noto Sans Gujarati" }),
  locale("Punjabi", "ਪੰਜਾਬੀ", "pa", "pa-IN", null, { font: "Noto Sans Gurmukhi" }),
  locale("Odia", "ଓଡ଼ିଆ", "or", "or-IN", null, { font: "Noto Sans Oriya" }),
  locale("Urdu", "اردو", "ur", "ur-PK", null, { rtl: true, font: "Noto Nastaliq Urdu" }),
  locale("Persian", "فارسی", "fa", null, "fa", { rtl: true, font: "Noto Sans Arabic" }),
  locale("Swahili", "Kiswahili", "sw", null, "sw"),
  locale("Catalan", "Català", "ca", "ca", "ca"),
  locale("Basque", "Euskara", "eu", null, "eu-ES"),
  locale("Icelandic", "Íslenska", "is", null, "is-IS", LATIN),
  locale("Estonian", "Eesti", "et", null, "et", LATIN),
  locale("Latvian", "Latviešu", "lv", null, "lv", LATIN),
  locale("Lithuanian", "Lietuvių", "lt", null, "lt", LATIN),
];

/** Finds a locale by saved name, store code or language tag. */
export const findLocale = (value: string | null | undefined): Locale | undefined => {
  const wanted = (value ?? "").trim().toLowerCase().replace(/_/g, "-");
  if (!wanted) return undefined;
  const matches = (candidate: string | null | undefined) => candidate?.toLowerCase() === wanted;
  return (
    LOCALES.find((entry) => matches(entry.name)) ??
    LOCALES.find((entry) => matches(entry.tag) || matches(entry.appStore) || matches(entry.googlePlay)) ??
    LOCALES.find((entry) => matches(entry.native)) ??
    LOCALES.find((entry) => entry.tag.toLowerCase().split("-")[0] === wanted)
  );
};

/** Folder name for an export: the store's code, or the language tag when the store has none. */
export const localeFolder = (value: string, store: "app-store" | "google-play"): string => {
  const entry = findLocale(value);
  if (!entry) return value.replace(/[^\p{L}\p{N}-]+/gu, "-").replace(/^-+|-+$/g, "") || "translation";
  return (store === "app-store" ? entry.appStore : entry.googlePlay) ?? entry.tag;
};
