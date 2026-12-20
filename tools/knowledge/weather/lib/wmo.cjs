// FRIDAY · tools/knowledge/weather · lib/wmo
// WMO weather interpretation codes (the `weather_code` Open-Meteo returns) in English and Hindi words.
const WMO = {
  0: ["clear sky", "साफ़ आसमान"],
  1: ["mainly clear", "ज़्यादातर साफ़"],
  2: ["partly cloudy", "आंशिक बादल"],
  3: ["overcast", "घने बादल"],
  45: ["fog", "कोहरा"],
  48: ["freezing fog", "जमने वाला कोहरा"],
  51: ["light drizzle", "हल्की फुहार"],
  53: ["drizzle", "फुहार"],
  55: ["heavy drizzle", "तेज़ फुहार"],
  56: ["light freezing drizzle", "हल्की जमने वाली फुहार"],
  57: ["freezing drizzle", "जमने वाली फुहार"],
  61: ["light rain", "हल्की बारिश"],
  63: ["rain", "बारिश"],
  65: ["heavy rain", "तेज़ बारिश"],
  66: ["light freezing rain", "हल्की जमने वाली बारिश"],
  67: ["freezing rain", "जमने वाली बारिश"],
  71: ["light snow", "हल्की बर्फ़बारी"],
  73: ["snow", "बर्फ़बारी"],
  75: ["heavy snow", "भारी बर्फ़बारी"],
  77: ["snow grains", "बर्फ़ के दाने"],
  80: ["light showers", "हल्की बौछारें"],
  81: ["showers", "बौछारें"],
  82: ["violent showers", "बहुत तेज़ बौछारें"],
  85: ["light snow showers", "हल्की बर्फ़ की बौछारें"],
  86: ["snow showers", "बर्फ़ की बौछारें"],
  95: ["thunderstorm", "आंधी-तूफ़ान"],
  96: ["thunderstorm with light hail", "हल्के ओलों के साथ तूफ़ान"],
  99: ["thunderstorm with heavy hail", "भारी ओलों के साथ तूफ़ान"],
};

/** `{en, hi}` for a code; an unknown code says so instead of guessing. */
function describe(code) {
  const row = WMO[Number(code)];
  return row ? { en: row[0], hi: row[1] } : { en: `weather code ${code}`, hi: `मौसम कोड ${code}` };
}

/** Codes that mean water or ice falling. */
const WET = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]);

module.exports = { WMO, describe, WET };
