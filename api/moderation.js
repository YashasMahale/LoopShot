// Username moderation: blocks profanity, slurs, sexual terms and names of
// notorious hateful figures / groups, including leetspeak ("h1tl3r"),
// separators ("hit.ler") and repeated letters ("hiiitler").
//
// obscenity handles general profanity with built-in false-positive protection
// ("assassin", "scunthorpe"). The lists below add what it doesn't cover.

const {
  RegExpMatcher,
  englishDataset,
  englishRecommendedTransformers
} = require('obscenity');

// Real names that contain a rude fragment (common Indian, Japanese and English names)
const NAME_WHITELIST = ['shita', 'rshit', 'kshit', 'fukuda', 'fukuoka', 'fukushima', 'dickson', 'dickens', 'dickinson', 'hancock', 'babcock', 'woodcock'];

const built = englishDataset.build();
const profanity = new RegExpMatcher({
  ...built,
  whitelistedTerms: [...(built.whitelistedTerms || []), ...NAME_WHITELIST],
  ...englishRecommendedTransformers
});

// Blocked anywhere inside a username (long/distinctive enough to have no innocent uses)
const BLOCKED_ANYWHERE = [
  // hate figures and groups
  'hitler', 'hitla', 'adolf', 'nazi', 'fuhrer', 'fuehrer', 'himmler', 'goebbels', 'heydrich',
  'eichmann', 'mengele', 'mussolini', 'binladen', 'binladin', 'alqaeda', 'alqaida',
  'kkk', 'kukluxklan', 'klansman', 'swastika', 'heilhitler', 'siegheil',
  'whitepower', 'whitepride', 'aryannation', 'thirdreich', 'holocaust', 'genocide',
  'taliban', 'alshabaab', 'polpot', 'idiamin', 'breivik', 'dylannroof',
  'unabomber', 'jeffreydahmer', 'dahmer', 'tedbundy', 'zodiackiller', 'charlesmanson',
  // slurs and sexual/explicit terms obscenity may miss in joined-up usernames
  'nigg', 'nigga', 'faggot', 'fagot', 'retard', 'tranny', 'kike', 'chink', 'gook',
  'wetback', 'beaner', 'raghead', 'towelhead', 'spastic',
  'porn', 'hentai', 'nsfw', 'xxx', 'onlyfans', 'dildo', 'vibrator', 'orgasm', 'horny',
  'boob', 'tits', 'titty', 'penis', 'vagina', 'pussy', 'blowjob', 'handjob', 'rimjob',
  'cumshot', 'creampie', 'milf', 'pedo', 'paedo', 'pedophile', 'molest', 'rapist',
  'incest', 'bestiality', 'nude', 'naked', 'sexy', 'stripper', 'hooker', 'whore', 'slut',
  'fuck', 'fuk', 'fck', 'phuck', 'shithead', 'bullshit', 'bitch', 'cunt', 'wank', 'twat',
  'bastard', 'asshole', 'arsehole', 'dickhead', 'motherf', 'killyourself', 'kys'
];

// Blocked only as the whole name or a whole part (to avoid "grape", "sussex", "cocktail")
const BLOCKED_WORDS = [
  'rape', 'sex', 'cock', 'dick', 'anal', 'anus', 'cum', 'fag', 'ass', 'shit', 'ss', 'isis',
  'suicide', 'terrorist', 'bomb', 'cocaine', 'heroin', 'meth',
  // impersonation
  'admin', 'moderator', 'loopshot', 'official', 'staff', 'support'
];

// Exceptions for real words that contain a blocked fragment
const ALLOWED = ['scunthorpe', 'cockpit', 'peacock', 'shitake', 'shiitake', 'therapist', 'grape', 'drape',
  'parish', 'torpedo', 'pedometer', 'retardant', 'fukuoka', 'fukuda', 'fukushima', 'tittle',
  'ishita', 'shitake'];

const LEET = { '0': 'o', '1': 'i', '2': 'z', '3': 'e', '4': 'a', '5': 's', '6': 'g', '7': 't', '8': 'b', '9': 'g', '@': 'a', '$': 's', '!': 'i', '|': 'l', '+': 't' };

function variants(name) {
  const lower = String(name || '').toLowerCase();
  const leet = lower.replace(/[0-9@$!|+]/g, c => LEET[c] || c);
  // "1" is often an L as well
  const leetL = lower.replace(/1/g, 'l').replace(/[0-9@$!|+]/g, c => LEET[c] || c);
  const out = new Set();
  [leet, leetL].forEach(v => {
    const joined = v.replace(/[^a-z]/g, '');
    out.add(joined);
    out.add(joined.replace(/(.)\1+/g, '$1'));        // hiiitler -> hitler
  });
  return { parts: leet.split(/[^a-z]+/).filter(Boolean), joined: [...out] };
}

function stripAllowed(s) {
  let r = s;
  ALLOWED.forEach(w => { r = r.split(w).join(''); });
  return r;
}

// Returns null when the name is fine, otherwise a reason string
function usernameProblem(name) {
  if (!name) return 'empty';
  const v = variants(name);

  for (const j of v.joined) {
    const s = stripAllowed(j);
    if (BLOCKED_ANYWHERE.some(w => s.includes(w.replace(/\s+/g, '')))) return 'blocked';
    if (BLOCKED_WORDS.includes(s)) return 'blocked';
  }
  if (v.parts.some(p => BLOCKED_WORDS.includes(p))) return 'blocked';

  // General profanity (handles its own leetspeak and false positives)
  const plain = String(name).replace(/[_.\-]/g, ' ');
  if (profanity.hasMatch(plain) || profanity.hasMatch(String(name))) return 'profanity';
  return null;
}

function isUsernameAllowed(name) {
  return usernameProblem(name) === null;
}

module.exports = { isUsernameAllowed, usernameProblem };
