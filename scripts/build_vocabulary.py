#!/usr/bin/env python3
"""Build 10,000-word Japanese university entrance exam vocabulary dataset.

Usage:
    python scripts/build_vocabulary.py dist/data/words.json --offline-script

Reads raw open-source corpora from raw_data/ (downloaded via scripts/download_sources.py):
  - EJDict-hand (Public Domain)
  - CEFR-J Vocabulary Profile 1.5 & Octanove C1/C2 1.0
  - NGSL 1.01, NAWL 1.0, TSL 1.1, BSL 1.01
  - FrequencyWords (en_50k.txt)
  - CMU Pronouncing Dictionary (cmudict.dict & LICENSE)
  - Tatoeba English & Japanese sentences and translation links (CC BY 2.0 FR)
"""

from __future__ import annotations

import argparse
import bz2
import csv
import json
import math
import re
import shutil
import string
import sys
import unicodedata
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "raw_data"

TARGET_COUNT = 10_000

VALID_WORD_RE = re.compile(r"^[a-z](?:[a-z-]{1,23}[a-z])?$")
TOKEN_RE = re.compile(r"[A-Za-z]+(?:-[A-Za-z]+)*")
JPN_CHAR_RE = re.compile(r"[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]")

# Pure inflection / redirect patterns in EJDict that shouldn't stand alone unless in core lemma lists
INFLECTION_ONLY_RE = re.compile(
    r"^(?:=\s*[A-Za-z-]+|"
    r"[A-Za-z-]+の(?:複数形|過去形|過去分詞|現在分詞|三人称単数現在|比較級|最上級|異綴|短縮形|略|古語|方言)[。．]?|"
    r"→\s*[A-Za-z-]+)$"
)

# Valid English consonant onsets for natural IPA stress mark placement
VALID_ONSETS = {
    "p", "t", "k", "b", "d", "ɡ", "f", "θ", "s", "ʃ", "h", "v", "ð", "z", "ʒ",
    "tʃ", "dʒ", "m", "n", "l", "r", "w", "j",
    "pl", "pr", "tr", "tw", "kl", "kr", "kw", "bl", "br", "dr", "dw", "ɡl", "ɡr", "ɡw",
    "fl", "fr", "θr", "θw", "sp", "st", "sk", "sf", "sm", "sn", "sl", "sw", "ʃr",
    "spl", "spr", "str", "skr", "skw",
    "pj", "bj", "tj", "dj", "kj", "ɡj", "mj", "nj", "fj", "vj", "hj", "sj",
}

ARPABET_CONSONANTS = {
    "B": "b", "CH": "tʃ", "D": "d", "DH": "ð", "F": "f", "G": "ɡ", "HH": "h",
    "JH": "dʒ", "K": "k", "L": "l", "M": "m", "N": "n", "NG": "ŋ", "P": "p",
    "R": "r", "S": "s", "SH": "ʃ", "T": "t", "TH": "θ", "V": "v", "W": "w",
    "Y": "j", "Z": "z", "ZH": "ʒ",
}

ARPABET_VOWELS = {
    "AA": ("ɑ", "ɑ"),
    "AE": ("æ", "æ"),
    "AH": ("ə", "ʌ"),
    "AO": ("ɔ", "ɔ"),
    "AW": ("aʊ", "aʊ"),
    "AY": ("aɪ", "aɪ"),
    "EH": ("ɛ", "ɛ"),
    "ER": ("ɚ", "ɝ"),
    "EY": ("eɪ", "eɪ"),
    "IH": ("ɪ", "ɪ"),
    "IY": ("i", "i"),
    "OW": ("oʊ", "oʊ"),
    "OY": ("ɔɪ", "ɔɪ"),
    "UH": ("ʊ", "ʊ"),
    "UW": ("u", "u"),
}

POS_MAP = {
    "noun": "名詞",
    "n": "名詞",
    "verb": "動詞",
    "v": "動詞",
    "adjective": "形容詞",
    "adj": "形容詞",
    "adverb": "副詞",
    "adv": "副詞",
    "preposition": "前置詞",
    "prep": "前置詞",
    "conjunction": "接続詞",
    "conj": "接続詞",
    "pronoun": "代名詞",
    "pron": "代名詞",
    "determiner": "限定詞",
    "det": "限定詞",
    "article": "冠詞",
    "art": "冠詞",
    "auxiliary": "助動詞",
    "modal": "助動詞",
    "modal auxiliary": "助動詞",
    "be-verb": "動詞",
    "do-verb": "動詞",
    "have-verb": "動詞",
    "interjection": "間投詞",
    "int": "間投詞",
    "number": "数詞",
    "num": "数詞",
    "infinitive": "不定詞",
}

CEFR_ORDER = {"A1": 1, "A2": 2, "B1": 3, "B2": 4, "C1": 5, "C2": 6}

# High-value entrance exam / Japanese Common Test (2024-2026) reading & academic vocabulary boost
COMMON_TEST_CORE = {
    "access", "achieve", "adapt", "address", "adopt", "advantage", "affect", "afford",
    "agriculture", "alternative", "amount", "analyze", "ancient", "annual", "appreciate",
    "approach", "appropriate", "area", "argue", "article", "artificial", "aspect", "assess",
    "assign", "assist", "associate", "assume", "atmosphere", "attach", "attempt", "attend",
    "attitude", "attract", "audience", "authority", "available", "average", "avoid", "aware",
    "balance", "barrier", "behavior", "benefit", "biodiversity", "budget", "campaign",
    "capacity", "carbon", "career", "category", "cause", "challenge", "characteristic",
    "chemical", "citizen", "climate", "cognitive", "collaborate", "colleague", "combine",
    "comment", "commercial", "commit", "committee", "communicate", "community", "compare",
    "compete", "complex", "component", "concentrate", "concept", "concern", "conclude",
    "condition", "conduct", "conference", "confidence", "confirm", "conflict", "connect",
    "consequence", "conservation", "consider", "consistent", "constant", "construct",
    "consume", "consumer", "contact", "contain", "contemporary", "content", "context",
    "continue", "contract", "contrast", "contribute", "control", "convenient", "conventional",
    "convert", "convince", "cooperate", "core", "corporate", "cost", "council", "create",
    "creative", "credit", "crisis", "criteria", "critical", "crop", "crucial", "cultural",
    "culture", "current", "curriculum", "custom", "customer", "cycle", "damage", "data",
    "debate", "decade", "decline", "decrease", "define", "definitely", "degree", "delay",
    "deliver", "demand", "democracy", "demonstrate", "depend", "depression", "describe",
    "design", "desire", "despite", "destroy", "detail", "detect", "determine", "develop",
    "device", "diet", "differ", "digital", "dilemma", "dimension", "direct", "disability",
    "disaster", "discipline", "discover", "discuss", "disease", "display", "distance",
    "distinct", "distribute", "district", "diverse", "diversity", "document", "domestic",
    "dominant", "donate", "dramatic", "drought", "duration", "dynamic", "ecological",
    "economic", "economy", "ecosystem", "educate", "education", "effect", "effective",
    "efficient", "effort", "elderly", "election", "electronic", "element", "eliminate",
    "emerge", "emergency", "emission", "emotion", "emphasis", "emphasize", "employ",
    "enable", "encourage", "energy", "engage", "enhance", "enormous", "ensure", "enterprise",
    "entertainment", "entire", "environment", "equal", "equipment", "equivalent", "era",
    "error", "essential", "establish", "estimate", "ethical", "ethics", "evaluate", "event",
    "eventually", "evidence", "evolution", "evolve", "examine", "example", "exceed",
    "exchange", "exclude", "exhibit", "exist", "expand", "expect", "expense", "experience",
    "experiment", "expert", "explain", "explore", "export", "expose", "express", "extend",
    "extensive", "extent", "external", "extinct", "extreme", "facility", "factor", "failure",
    "familiar", "feature", "federal", "feedback", "festival", "fiction", "field", "figure",
    "finance", "financial", "finding", "flexible", "flood", "focus", "forecast", "foreign",
    "forest", "formal", "format", "former", "formula", "fossil", "foundation", "framework",
    "frequent", "fuel", "function", "fund", "fundamental", "furthermore", "future", "gain",
    "gap", "gender", "gene", "generate", "generation", "genetic", "geography", "global",
    "goal", "government", "gradual", "graduate", "grant", "graph", "gravity", "greenhouse",
    "growth", "guarantee", "guideline", "habit", "habitat", "handle", "harm", "harvest",
    "hazard", "health", "heritage", "hesitate", "highlight", "historian", "historic",
    "history", "household", "housing", "human", "humanity", "hypothesis", "ideal", "identical",
    "identify", "identity", "ignore", "illustrate", "image", "imagine", "immediate", "immigrant",
    "impact", "implement", "implication", "imply", "import", "important", "impose", "impress",
    "improve", "incentive", "incident", "include", "income", "incorporate", "increase",
    "incredible", "independent", "index", "indicate", "individual", "industrial", "industry",
    "inequality", "inevitable", "infect", "infection", "inflation", "influence", "inform",
    "information", "infrastructure", "ingredient", "inhabitant", "initial", "initiative",
    "injury", "innovation", "innovative", "input", "inquiry", "insect", "insight", "inspect",
    "inspire", "install", "instance", "instant", "instead", "instinct", "institute",
    "institution", "instruct", "instrument", "insurance", "integrate", "intellectual",
    "intelligence", "intend", "intense", "interact", "interaction", "interest", "internal",
    "international", "internet", "interpret", "interval", "intervene", "interview", "introduce",
    "invade", "invent", "invest", "investigate", "investment", "involve", "isolate", "issue",
    "item", "journal", "journey", "judge", "judgment", "justice", "justify", "knowledge",
    "label", "labor", "laboratory", "lack", "landscape", "language", "launch", "layer",
    "leadership", "lecture", "legal", "legislation", "leisure", "level", "liberal", "liberty",
    "library", "lifestyle", "likely", "limit", "link", "literacy", "literature", "livestock",
    "local", "locate", "location", "logic", "logical", "loneliness", "long-term", "luxury",
    "maintain", "major", "majority", "manage", "management", "manner", "manufacture",
    "marine", "market", "marketing", "mass", "massive", "material", "mature", "maximum",
    "meanwhile", "measure", "mechanism", "media", "medical", "medicine", "medium", "memory",
    "mental", "mention", "merely", "method", "migrant", "migrate", "military", "mineral",
    "minimal", "minimum", "minor", "minority", "mission", "mobile", "mode", "model",
    "moderate", "modern", "modify", "monitor", "moral", "moreover", "motivate", "motivation",
    "movement", "multiple", "municipal", "museum", "mutual", "mystery", "narrative", "nation",
    "national", "native", "natural", "nature", "navigate", "necessary", "negative", "neglect",
    "negotiate", "neighborhood", "network", "neutral", "nevertheless", "normal", "notable",
    "notion", "novel", "nuclear", "numerous", "nutrition", "obesity", "object", "objective",
    "obligation", "observe", "obstacle", "obtain", "obvious", "occasion", "occupation",
    "occupy", "occur", "ocean", "offend", "offer", "official", "online", "operate", "opinion",
    "opponent", "opportunity", "oppose", "opposite", "option", "organic", "organism",
    "organization", "organize", "origin", "original", "outcome", "output", "overall",
    "overcome", "overseas", "overwhelming", "oxygen", "packaging", "pandemic", "panel",
    "paragraph", "parallel", "parent", "parliament", "participant", "participate", "particle",
    "particular", "partner", "passage", "passenger", "passion", "passive", "patent", "patient",
    "pattern", "pause", "payment", "peace", "peak", "peer", "penalty", "perceive", "percent",
    "percentage", "perception", "perform", "performance", "period", "permanent", "permission",
    "permit", "persist", "personal", "personality", "perspective", "persuade", "pesticide",
    "phase", "phenomenon", "philosophy", "physical", "physician", "pioneer", "planet",
    "plastic", "platform", "policy", "political", "politics", "pollute", "pollution", "popular",
    "population", "portion", "portrait", "pose", "position", "positive", "possess", "possible",
    "potential", "poverty", "practical", "practice", "praise", "precaution", "precise",
    "predict", "prefer", "preference", "prejudice", "prepare", "prescribe", "presence",
    "present", "preserve", "president", "pressure", "prevent", "previous", "primary", "prime",
    "principal", "principle", "priority", "privacy", "private", "privilege", "probability",
    "problem", "procedure", "proceed", "process", "produce", "product", "production",
    "productive", "profession", "professional", "professor", "profile", "profit", "program",
    "progress", "prohibit", "project", "prominent", "promise", "promote", "prompt", "proof",
    "proper", "property", "proportion", "proposal", "propose", "prospect", "prosperity",
    "protect", "protein", "protest", "prove", "provide", "province", "psychological",
    "psychology", "public", "publication", "publish", "purchase", "pure", "purpose", "pursue",
    "qualify", "quality", "quantity", "quarter", "questionnaire", "quote", "racial", "radical",
    "raise", "random", "range", "rank", "rapid", "rare", "rate", "rather", "ratio", "rational",
    "raw", "react", "reaction", "realistic", "reality", "realize", "reason", "reasonable",
    "recall", "receive", "recent", "reception", "recipe", "recipient", "recognize", "recommend",
    "record", "recover", "recreation", "recruit", "recycle", "reduce", "refer", "reference",
    "reflect", "reform", "refugee", "refuse", "regard", "regardless", "regime", "region",
    "regional", "register", "regret", "regular", "regulate", "regulation", "reinforce",
    "reject", "relate", "relation", "relationship", "relative", "relax", "release", "relevant",
    "reliable", "relief", "relieve", "religion", "religious", "reluctant", "rely", "remain",
    "remark", "remarkable", "remedy", "remember", "remind", "remote", "remove", "renewable",
    "rent", "repair", "repeat", "replace", "reply", "report", "represent", "representative",
    "reproduce", "republic", "reputation", "request", "require", "requirement", "rescue",
    "research", "researcher", "resemble", "reserve", "resident", "resign", "resist",
    "resolution", "resolve", "resort", "resource", "respect", "respond", "response",
    "responsibility", "responsible", "restore", "restrict", "result", "retail", "retain",
    "retire", "retreat", "retrieve", "return", "reveal", "revenue", "reverse", "review",
    "revise", "revive", "revolution", "reward", "rhythm", "ridiculous", "risk", "ritual",
    "rival", "robot", "role", "route", "routine", "royal", "ruin", "rural", "sacrifice",
    "safety", "salary", "sample", "satellite", "satisfy", "scale", "scandal", "scarce",
    "scenario", "scene", "schedule", "scheme", "scholar", "scholarship", "science",
    "scientific", "scientist", "scope", "score", "screen", "script", "sculpture", "search",
    "season", "secondary", "secret", "section", "sector", "secure", "security", "seek",
    "segment", "seize", "select", "selection", "self-esteem", "semester", "seminar", "senior",
    "sensation", "sense", "sensible", "sensitive", "sentence", "separate", "sequence", "series",
    "serious", "service", "session", "setting", "settle", "settlement", "severe", "shadow",
    "shallow", "shape", "share", "shelter", "shift", "shortage", "shortly", "shrink", "sight",
    "signal", "signature", "significance", "significant", "silence", "similar", "simple",
    "simulate", "simultaneous", "sincere", "single", "site", "situation", "skill", "slavery",
    "slightly", "slope", "smart", "smartphone", "smooth", "social", "society", "software",
    "soil", "solar", "sole", "solid", "solution", "solve", "somewhat", "sophisticated",
    "source", "southern", "space", "span", "spare", "spatial", "species", "specific",
    "specify", "specimen", "spectacle", "spectrum", "speech", "sphere", "spirit", "spiritual",
    "spite", "split", "sponsor", "spontaneous", "spread", "stable", "stadium", "staff", "stage",
    "stake", "standard", "starve", "statement", "statistic", "statue", "status", "steady",
    "steel", "steep", "stem", "stereotype", "stimulate", "stimulus", "stock", "storage",
    "store", "strain", "strand", "strange", "stranger", "strategic", "strategy", "stream",
    "strength", "strengthen", "stress", "stretch", "strict", "strike", "string", "strip",
    "strive", "stroke", "structure", "struggle", "studio", "study", "stuff", "stumble",
    "style", "subject", "subjective", "submit", "subsequent", "subsidy", "substance",
    "substantial", "substitute", "subtle", "suburb", "suburban", "succeed", "success",
    "successful", "succession", "sudden", "suffer", "sufficient", "suggest", "suggestion",
    "suicide", "suit", "suitable", "summary", "summit", "superficial", "superior", "supervise",
    "supplement", "supply", "support", "suppose", "suppress", "supreme", "surface", "surge",
    "surgeon", "surgery", "surplus", "surprise", "surrender", "surround", "survey", "survival",
    "survive", "suspect", "suspend", "sustain", "sustainable", "swallow", "swap", "swear",
    "sweep", "swift", "symbol", "symbolic", "sympathy", "symptom", "syndrome", "system",
    "systematic", "tackle", "tactic", "talent", "target", "task", "taste", "tax", "taxpayer",
    "technique", "technology", "teenager", "telecommunication", "temperature", "temple",
    "temporary", "tempt", "tenant", "tend", "tendency", "tender", "tension", "term", "terminal",
    "terminate", "terrace", "terrain", "terrible", "territory", "terror", "testimony", "text",
    "textbook", "textile", "texture", "theme", "theoretical", "theory", "therapy", "thereby",
    "therefore", "thermal", "thesis", "thick", "thorough", "thought", "threat", "threaten",
    "threshold", "thrive", "throughout", "thrust", "timber", "timeline", "tiny", "tissue",
    "title", "tobacco", "tolerate", "tolerance", "tone", "topic", "total", "tough", "tourism",
    "tourist", "tournament", "toward", "toxic", "trace", "track", "trade", "tradition",
    "traditional", "traffic", "tragedy", "tragic", "trail", "trait", "transaction",
    "transfer", "transform", "transition", "translate", "translation", "transmit",
    "transparent", "transport", "transportation", "trap", "trauma", "travel", "treasure",
    "treat", "treatment", "treaty", "tremendous", "trend", "trial", "tribe", "tribute",
    "trick", "trigger", "triumph", "trivial", "tropical", "trouble", "trust", "truth",
    "tuition", "tumor", "tunnel", "turbulent", "tutor", "typical", "ultimate", "unable",
    "unanimous", "unaware", "uncertain", "unconscious", "undergo", "undergraduate",
    "underline", "underlying", "undermine", "understand", "undertake", "unemployment",
    "unexpected", "unfair", "unfold", "unfortunate", "uniform", "unify", "union", "unique",
    "unit", "unite", "unity", "universal", "universe", "university", "unknown", "unless",
    "unlike", "unlikely", "unprecedented", "unusual", "update", "upgrade", "uphold", "urban",
    "urbanization", "urge", "urgent", "usage", "useful", "useless", "user", "utility",
    "utilize", "utter", "vacant", "vacation", "vaccine", "vacuum", "vague", "valid", "valley",
    "valuable", "value", "vanish", "variable", "variation", "variety", "various", "vary",
    "vast", "vegetable", "vegetation", "vehicle", "venture", "venue", "verbal", "verdict",
    "verify", "version", "versus", "vertical", "vessel", "veteran", "via", "viable",
    "vibrant", "vicious", "victim", "victory", "video", "view", "viewpoint", "vigor",
    "village", "violate", "violation", "violence", "violent", "virtual", "virtue", "virus",
    "visa", "visible", "vision", "visit", "visitor", "visual", "vital", "vitamin", "vivid",
    "vocabulary", "vocal", "vocation", "voice", "volatile", "volcano", "volume", "voluntary",
    "volunteer", "vote", "voter", "voyage", "vulnerable", "wage", "wander", "warehouse",
    "warfare", "warmth", "warn", "warning", "warrant", "waste", "water", "wealth", "wealthy",
    "weapon", "wear", "weather", "weave", "website", "wedding", "weed", "welfare", "western",
    "wetland", "wheat", "whereas", "whereby", "widespread", "widow", "width", "wilderness",
    "wildlife", "willing", "willingness", "wisdom", "withdraw", "witness", "wonder",
    "wooden", "wool", "workforce", "workload", "workplace", "workshop", "worldwide", "worry",
    "worse", "worship", "worth", "worthwhile", "worthy", "wound", "wrap", "wreck", "wrestle",
    "wrinkle", "writer", "yield", "youth", "zone",
}


def normalize_key(text: str) -> str:
    return unicodedata.normalize("NFKC", text.strip()).lower()


def arpabet_to_ipa(phones_str: str) -> str:
    tokens = phones_str.strip().split()
    if not tokens:
        return ""

    # Parse into (ipa_symbol, is_vowel, stress)
    parsed: list[tuple[str, bool, int]] = []
    for tok in tokens:
        if tok[-1] in "012":
            base, stress = tok[:-1], int(tok[-1])
            if base in ARPABET_VOWELS:
                unstressed, stressed = ARPABET_VOWELS[base]
                sym = unstressed if stress == 0 else stressed
                parsed.append((sym, True, stress))
        elif tok in ARPABET_CONSONANTS:
            parsed.append((ARPABET_CONSONANTS[tok], False, -1))

    if not parsed:
        return ""

    vowel_indices = [i for i, item in enumerate(parsed) if item[1]]
    if not vowel_indices:
        return "/" + "".join(item[0] for item in parsed) + "/"

    # Determine stress insertion positions using maximal valid English onset
    stress_before: dict[int, str] = {}
    multi_syllable = len(vowel_indices) > 1
    for vi_idx, v_pos in enumerate(vowel_indices):
        stress = parsed[v_pos][2]
        if stress not in (1, 2):
            continue
        if stress == 1 and not multi_syllable:
            # Single-syllable words still cleanly show no clutter or standard stress; omit stress on monosyllables
            continue
        mark = "ˈ" if stress == 1 else "ˌ"
        prev_v = vowel_indices[vi_idx - 1] if vi_idx > 0 else -1
        onset_start = v_pos
        # Walk backwards through preceding consonants to find longest valid onset
        for cand in range(v_pos - 1, prev_v, -1):
            cluster = "".join(parsed[k][0] for k in range(cand, v_pos))
            if cluster in VALID_ONSETS:
                onset_start = cand
            else:
                break
        if prev_v == -1:
            onset_start = 0
        stress_before[onset_start] = mark

    out = []
    for idx, (sym, _, _) in enumerate(parsed):
        if idx in stress_before:
            out.append(stress_before[idx])
        out.append(sym)
    return "/" + "".join(out) + "/"


def load_cmudict() -> dict[str, str]:
    path = RAW_DIR / "cmudict.dict"
    ipa_map: dict[str, str] = {}
    if not path.exists():
        return ipa_map
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith(";;;"):
                continue
            # Strip inline comments
            if " #" in line:
                line = line.split(" #", 1)[0].strip()
            parts = line.split(None, 1)
            if len(parts) != 2:
                continue
            word, phones = parts
            # Skip alternate pronunciations like word(2)
            if "(" in word:
                continue
            key = normalize_key(word)
            if key not in ipa_map:
                ipa = arpabet_to_ipa(phones)
                if ipa:
                    ipa_map[key] = ipa
    return ipa_map


def load_ejdict() -> dict[str, str]:
    ej_dir = RAW_DIR / "ejdict"
    data: dict[str, str] = {}
    for ch in string.ascii_lowercase:
        p = ej_dir / f"{ch}.txt"
        if not p.exists():
            continue
        with open(p, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if "\t" not in line:
                    continue
                head, meaning = line.rstrip("\r\n").split("\t", 1)
                head = head.strip()
                meaning = re.sub(r"\s+", " ", meaning.strip())
                if not head or not meaning:
                    continue
                # Handle comma-separated headword variants in EJDict (e.g. "color,colour")
                variants = [v.strip() for v in head.split(",") if v.strip()]
                for variant in variants:
                    if not VALID_WORD_RE.match(variant.lower()):
                        continue
                    key = normalize_key(variant)
                    # Keep lowercase or prefer primary entry if not yet set
                    if key not in data:
                        data[key] = meaning
                    elif variant.islower() and INFLECTION_ONLY_RE.match(data[key]) and not INFLECTION_ONLY_RE.match(meaning):
                        data[key] = meaning
    return data


def load_cefr_profiles() -> tuple[dict[str, str], dict[str, list[str]]]:
    cefr_map: dict[str, str] = {}
    pos_map: dict[str, list[str]] = defaultdict(list)

    def add_pos(key: str, raw_pos: str) -> None:
        raw_pos = raw_pos.strip().lower()
        jp = POS_MAP.get(raw_pos)
        if jp and jp not in pos_map[key]:
            pos_map[key].append(jp)

    for fname in ("cefrj-vocabulary-profile-1.5.csv", "octanove-vocabulary-profile-c1c2-1.0.csv"):
        path = RAW_DIR / fname
        if not path.exists():
            continue
        with open(path, encoding="utf-8-sig", newline="") as fh:
            reader = csv.DictReader(fh)
            for row in reader:
                hw = (row.get("headword") or "").strip()
                level = (row.get("CEFR") or "").strip().upper()
                pos = (row.get("pos") or "").strip()
                if not hw or level not in CEFR_ORDER:
                    continue
                for variant in hw.split("/"):
                    v = variant.strip().lower()
                    if not VALID_WORD_RE.match(v):
                        continue
                    key = normalize_key(v)
                    if key not in cefr_map or CEFR_ORDER[level] < CEFR_ORDER[cefr_map[key]]:
                        cefr_map[key] = level
                    add_pos(key, pos)
    return cefr_map, pos_map


def load_ngsl_nawl() -> tuple[dict[str, int], dict[str, int], set[str], dict[str, str], dict[str, list[str]]]:
    ngsl_rank: dict[str, int] = {}
    nawl_rank: dict[str, int] = {}
    extra_academic: set[str] = set()
    ja_fallback: dict[str, str] = {}
    pos_extra: dict[str, list[str]] = defaultdict(list)

    def add_pos(key: str, raw_pos: str) -> None:
        for part in re.split(r"[,;/]", raw_pos.lower()):
            jp = POS_MAP.get(part.strip())
            if jp and jp not in pos_extra[key]:
                pos_extra[key].append(jp)

    ngsl_csv = RAW_DIR / "NGSL-1.01.csv"
    if ngsl_csv.exists():
        with open(ngsl_csv, encoding="utf-8-sig", newline="") as fh:
            for idx, row in enumerate(csv.reader(fh), start=1):
                if not row:
                    continue
                lemma = row[0].strip().lower()
                if VALID_WORD_RE.match(lemma) and lemma not in ngsl_rank:
                    ngsl_rank[lemma] = idx

    ngsl_ja = RAW_DIR / "NGSL-1.01_en_ja.csv"
    if ngsl_ja.exists():
        with open(ngsl_ja, encoding="utf-8-sig", newline="") as fh:
            reader = csv.reader(fh)
            header = next(reader, None)
            for row in reader:
                if len(row) < 5:
                    continue
                lemma = row[1].strip().lower()
                pos = row[2].strip()
                ja = row[4].strip()
                if VALID_WORD_RE.match(lemma):
                    if pos:
                        add_pos(lemma, pos)
                    if ja and JPN_CHAR_RE.search(ja):
                        ja_fallback.setdefault(lemma, ja)

    nawl_csv = RAW_DIR / "NAWL-1.0.csv"
    if nawl_csv.exists():
        with open(nawl_csv, encoding="utf-8-sig", newline="") as fh:
            for idx, row in enumerate(csv.reader(fh), start=1):
                if not row:
                    continue
                lemma = row[0].strip().lower()
                if VALID_WORD_RE.match(lemma) and lemma not in nawl_rank:
                    nawl_rank[lemma] = idx

    nawl_ja = RAW_DIR / "NAWL-1.0_en_ja.csv"
    if nawl_ja.exists():
        with open(nawl_ja, encoding="utf-8-sig", newline="") as fh:
            reader = csv.reader(fh)
            header = next(reader, None)
            for row in reader:
                if len(row) < 4:
                    continue
                lemma = row[0].strip().lower()
                pos = row[2].strip()
                ja = row[3].strip()
                if VALID_WORD_RE.match(lemma):
                    if pos:
                        add_pos(lemma, pos)
                    if ja and JPN_CHAR_RE.search(ja):
                        ja_fallback.setdefault(lemma, ja.replace("；", " / "))

    for fname in ("TSL-1.1_en.csv", "BSL-1.01.txt"):
        p = RAW_DIR / fname
        if not p.exists():
            continue
        with open(p, encoding="utf-8-sig", errors="replace") as fh:
            for line in fh:
                w = line.split(",")[0].strip().lower()
                if VALID_WORD_RE.match(w):
                    extra_academic.add(w)

    return ngsl_rank, nawl_rank, extra_academic, ja_fallback, pos_extra


def load_freq() -> dict[str, int]:
    path = RAW_DIR / "en_50k.txt"
    freq_rank: dict[str, int] = {}
    if not path.exists():
        return freq_rank
    with open(path, encoding="utf-8", errors="replace") as fh:
        for idx, line in enumerate(fh, start=1):
            parts = line.strip().split()
            if not parts:
                continue
            w = parts[0].lower()
            if VALID_WORD_RE.match(w) and w not in freq_rank:
                freq_rank[w] = idx
    return freq_rank


def load_existing_expression_keys(expr_path: Path) -> set[str]:
    keys: set[str] = set()
    if not expr_path.exists():
        return keys
    text = expr_path.read_text(encoding="utf-8")
    # Match "word": "..." inside expressions.js
    for m in re.finditer(r'"word"\s*:\s*"([^"]+)"', text):
        keys.add(normalize_key(m.group(1)))
    return keys


def is_good_eng_sentence(text: str) -> bool:
    n = len(text)
    if n < 24 or n > 120:
        return False
    if not text[0].isupper() or text[-1] not in ".?!":
        return False
    if any(ch in text for ch in ("http", "www.", "@", "[", "]", "{", "}", "<", ">", "*", "_", "\t", "\\", "—")):
        return False
    # Skip sentences with lots of digits or ALL CAPS tokens
    if sum(c.isdigit() for c in text) > 4:
        return False
    words = text.split()
    if len(words) < 5 or len(words) > 22:
        return False
    # Avoid sentences with too many proper-noun-looking capitalized tokens (e.g. Tom/Mary heavy dialog)
    return True


def score_sentence(text: str, has_jpn: bool) -> float:
    score = 100.0 if has_jpn else 0.0
    n = len(text)
    # Ideal length around 55-85 chars
    score -= abs(n - 68) * 0.4
    # Slightly penalize repetitive "Tom" / "Mary" Tatoeba sentences so variety stays high
    lower = text.lower()
    if "tom" in lower or "mary" in lower:
        score -= 18.0
    if text.endswith("."):
        score += 4.0
    if '"' not in text and "“" not in text:
        score += 3.0
    return score


def load_tatoeba_examples(target_words: set[str]) -> dict[str, dict]:
    print("Loading Tatoeba Japanese sentences & links...")
    links_path = RAW_DIR / "eng-jpn_links.tsv.bz2"
    jpn_path = RAW_DIR / "jpn_sentences_detailed.tsv.bz2"
    eng_path = RAW_DIR / "eng_sentences_detailed.tsv.bz2"

    # 1. Load eng -> [jpn_ids] links
    eng_to_jpn: dict[int, list[int]] = defaultdict(list)
    needed_jpn: set[int] = set()
    with bz2.open(links_path, "rt", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            parts = line.rstrip("\r\n").split("\t")
            if len(parts) < 2:
                continue
            try:
                eid = int(parts[0])
                jid = int(parts[1])
            except ValueError:
                continue
            if len(eng_to_jpn[eid]) < 3:
                eng_to_jpn[eid].append(jid)
                needed_jpn.add(jid)

    # 2. Load needed Japanese sentences
    jpn_sentences: dict[int, tuple[str, str]] = {}
    with bz2.open(jpn_path, "rt", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            parts = line.rstrip("\r\n").split("\t")
            if len(parts) < 4:
                continue
            try:
                jid = int(parts[0])
            except ValueError:
                continue
            if jid not in needed_jpn:
                continue
            text = parts[2].strip()
            author = parts[3].strip()
            if author == r"\N":
                author = ""
            if 6 <= len(text) <= 110 and JPN_CHAR_RE.search(text):
                jpn_sentences[jid] = (text, author)

    # Map eng_id -> best (jpn_id, jpn_text, jpn_author)
    best_jpn_for_eng: dict[int, tuple[int, str, str]] = {}
    for eid, jids in eng_to_jpn.items():
        for jid in jids:
            if jid in jpn_sentences:
                jtxt, jauth = jpn_sentences[jid]
                best_jpn_for_eng[eid] = (jid, jtxt, jauth)
                break
    del eng_to_jpn, jpn_sentences, needed_jpn
    print(f"  Linked English-Japanese pairs available: {len(best_jpn_for_eng):,}")

    # 3. Scan English sentences and keep top candidates per target word
    # Store up to 4 candidates per word: (score, eid, eng_text, eng_author, jpn_tuple_or_None)
    print("Scanning Tatoeba English sentences for target words...")
    candidates: dict[str, list[tuple[float, int, str, str, tuple[int, str, str] | None]]] = defaultdict(list)

    with bz2.open(eng_path, "rt", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            parts = line.rstrip("\r\n").split("\t")
            if len(parts) < 4:
                continue
            text = parts[2].strip()
            if not is_good_eng_sentence(text):
                continue
            try:
                eid = int(parts[0])
            except ValueError:
                continue
            jpn_info = best_jpn_for_eng.get(eid)
            has_jpn = jpn_info is not None

            tokens = set(t.lower() for t in TOKEN_RE.findall(text))
            matched = tokens & target_words
            if not matched:
                continue

            author = parts[3].strip()
            if author == r"\N":
                author = ""
            sc = score_sentence(text, has_jpn)

            for w in matched:
                lst = candidates[w]
                if len(lst) < 5:
                    lst.append((sc, eid, text, author, jpn_info))
                    if len(lst) == 5:
                        lst.sort(key=lambda x: x[0], reverse=True)
                elif sc > lst[-1][0]:
                    lst[-1] = (sc, eid, text, author, jpn_info)
                    lst.sort(key=lambda x: x[0], reverse=True)

    # 4. Assign unique sentences greedily (rarest words first to maximize unique sentence usage!)
    chosen: dict[str, dict] = {}
    used_eids: set[int] = set()
    words_by_scarcity = sorted(candidates.keys(), key=lambda w: len(candidates[w]))

    for w in words_by_scarcity:
        lst = sorted(candidates[w], key=lambda x: x[0], reverse=True)
        picked = None
        for cand in lst:
            if cand[1] not in used_eids:
                picked = cand
                break
        if picked is None:
            picked = lst[0]
        _, eid, text, author, jpn_info = picked
        used_eids.add(eid)
        rec = {
            "example": text,
            "source": f"https://tatoeba.org/en/sentences/show/{eid}",
        }
        if author:
            rec["author"] = author
        if jpn_info is not None:
            jid, jtxt, jauth = jpn_info
            rec["translation"] = jtxt
            rec["translationSource"] = f"https://tatoeba.org/en/sentences/show/{jid}"
            if jauth:
                rec["translationAuthor"] = jauth
        chosen[w] = rec

    print(f"  Matched Tatoeba examples for {len(chosen):,} / {len(target_words):,} candidate words")
    return chosen


def clean_meaning(raw: str) -> str:
    text = re.sub(r"\s+", " ", raw.strip())
    # Remove leading cross-reference redirect like "=skillfully / " when followed by real Japanese senses
    text = re.sub(r"^=\s*[A-Za-z-]+\s*/\s*", "", text)
    # Ensure slash separators have spaces for clean primary meaning extraction
    text = re.sub(r"\s*/\s*", " / ", text)
    return text.strip()


def infer_pos_from_ejdict(meaning: str) -> str:
    # Subtle heuristic only if no explicit POS from CEFR-J/NGSL/NAWL
    if not meaning:
        return ""
    if "〈名〉" in meaning or "〔名〕" in meaning:
        return "名詞"
    if "〈動〉" in meaning or "〔動〕" in meaning or "〈他〉" in meaning or "〈自〉" in meaning:
        return "動詞"
    if "〈形〉" in meaning or "〔形〕" in meaning:
        return "形容詞"
    if "〈副〉" in meaning or "〔副〕" in meaning:
        return "副詞"
    return ""


def compute_rank_score(
    word: str,
    cefr_map: dict[str, str],
    ngsl_rank: dict[str, int],
    nawl_rank: dict[str, int],
    extra_academic: set[str],
    freq_rank: dict[str, int],
    has_ipa: bool,
    has_jpn_trans: bool,
) -> float:
    """Lower score = earlier (more foundational) rank in 1..10,000."""
    cefr = cefr_map.get(word)
    ngsl = ngsl_rank.get(word)
    nawl = nawl_rank.get(word)
    freq = freq_rank.get(word, 60_000)

    # Base tier score
    if cefr == "A1":
        tier = 100.0
    elif cefr == "A2":
        tier = 220.0
    elif ngsl is not None and ngsl <= 1500:
        tier = 240.0
    elif cefr == "B1":
        tier = 380.0
    elif ngsl is not None:
        tier = 400.0
    elif nawl is not None:
        tier = 520.0
    elif cefr == "B2":
        tier = 560.0
    elif word in COMMON_TEST_CORE:
        tier = 590.0
    elif word in extra_academic:
        tier = 660.0
    elif cefr == "C1":
        tier = 760.0
    elif cefr == "C2":
        tier = 860.0
    else:
        tier = 920.0

    # Within-tier refinement using NGSL/NAWL/frequency
    freq_component = math.log10(freq + 10.0) * 38.0
    ngsl_bonus = -55.0 * (1.0 - min(ngsl, 3000) / 3000.0) if ngsl is not None else 0.0
    nawl_bonus = -30.0 * (1.0 - min(nawl, 1000) / 1000.0) if nawl is not None else 0.0
    ct_bonus = -25.0 if word in COMMON_TEST_CORE else 0.0
    ipa_penalty = 0.0 if has_ipa else 35.0
    trans_bonus = -12.0 if has_jpn_trans else 0.0
    hyphen_penalty = 40.0 if "-" in word else 0.0

    return tier + freq_component + ngsl_bonus + nawl_bonus + ct_bonus + ipa_penalty + trans_bonus + hyphen_penalty


def build_words(out_json: Path, offline_script: bool) -> int:
    if not RAW_DIR.exists():
        print("raw_data/ directory not found. Run `python scripts/download_sources.py` first.", file=sys.stderr)
        return 1

    print("Loading dictionaries and word lists...")
    ipa_map = load_cmudict()
    ejdict = load_ejdict()
    cefr_map, cefr_pos = load_cefr_profiles()
    ngsl_rank, nawl_rank, extra_academic, ja_fallback, ngsl_pos = load_ngsl_nawl()
    freq_rank = load_freq()

    expr_path = out_json.parent / "expressions.js"
    expr_keys = load_existing_expression_keys(expr_path)
    print(f"  CMUdict IPA entries: {len(ipa_map):,}")
    print(f"  EJDict entries:      {len(ejdict):,}")
    print(f"  CEFR-J/Octanove:     {len(cefr_map):,}")
    print(f"  NGSL / NAWL:         {len(ngsl_rank):,} / {len(nawl_rank):,}")
    print(f"  Freq words:          {len(freq_rank):,}")
    print(f"  Excluded expr keys:  {len(expr_keys):,}")

    # Build candidate pool of genuine English words with Japanese meanings
    core_lemmas = set(cefr_map) | set(ngsl_rank) | set(nawl_rank) | extra_academic | COMMON_TEST_CORE
    candidate_pool: set[str] = set()

    for w in core_lemmas | set(ejdict):
        if not VALID_WORD_RE.match(w):
            continue
        if len(w) < 2:
            continue
        if w in expr_keys:
            continue

        # Must have a real Japanese meaning
        raw_m = ejdict.get(w, "")
        # Skip variant spellings like "=skillfully / ..." when canonical spelling exists and word isn't in NGSL/CEFR-J A1-B2
        if raw_m.startswith("=") and w not in ngsl_rank and cefr_map.get(w) not in ("A1", "A2", "B1", "B2"):
            m_ref = re.match(r"^=\s*([a-z-]+)", raw_m.lower())
            if m_ref and m_ref.group(1) in ejdict and m_ref.group(1) != w:
                continue
        if not raw_m or INFLECTION_ONLY_RE.match(raw_m):
            raw_m = ja_fallback.get(w, "")
        if not raw_m or not JPN_CHAR_RE.search(raw_m):
            continue

        # Filter out non-core noisy/rare words that are neither in core lists nor in top 50k freq nor in CMUdict
        if w not in core_lemmas:
            if w not in freq_rank and w not in ipa_map:
                continue
            # Exclude very obscure hyphenated words outside core lists
            if "-" in w:
                continue

        candidate_pool.add(w)

    print(f"  Candidate vocabulary pool: {len(candidate_pool):,}")

    # Match Tatoeba sentences against candidate pool
    tatoeba_map = load_tatoeba_examples(candidate_pool)

    # Keep only words that got a genuine Tatoeba example sentence
    eligible = [w for w in candidate_pool if w in tatoeba_map]
    print(f"  Eligible words with meaning + Tatoeba example: {len(eligible):,}")

    if len(eligible) < TARGET_COUNT:
        print(f"ERROR: Only {len(eligible)} eligible words found, fewer than {TARGET_COUNT}!", file=sys.stderr)
        return 1

    # Score and sort pedagogically
    scored = []
    for w in eligible:
        ex = tatoeba_map[w]
        has_ipa = w in ipa_map
        has_trans = "translation" in ex
        sc = compute_rank_score(
            w, cefr_map, ngsl_rank, nawl_rank, extra_academic, freq_rank, has_ipa, has_trans
        )
        scored.append((sc, w))

    scored.sort(key=lambda x: (x[0], x[1]))
    selected = [w for _, w in scored[:TARGET_COUNT]]

    # Build final JSON objects
    items = []
    stats = {"ipa": 0, "translation": 0, "pos": 0, "cefr": 0}
    for w in selected:
        raw_m = ejdict.get(w, "")
        if not raw_m or INFLECTION_ONLY_RE.match(raw_m):
            raw_m = ja_fallback.get(w, "")
        meaning = clean_meaning(raw_m)
        ex = tatoeba_map[w]

        entry: dict[str, str] = {
            "word": w,
            "meaning": meaning,
            "example": ex["example"],
        }
        if "translation" in ex:
            entry["translation"] = ex["translation"]
            stats["translation"] += 1
        if w in ipa_map:
            entry["ipa"] = ipa_map[w]
            stats["ipa"] += 1

        # POS
        pos_list = []
        for p in cefr_pos.get(w, []) + ngsl_pos.get(w, []):
            if p not in pos_list:
                pos_list.append(p)
        if pos_list:
            entry["pos"] = "・".join(pos_list[:2])
            stats["pos"] += 1
        else:
            inferred = infer_pos_from_ejdict(meaning)
            if inferred:
                entry["pos"] = inferred
                stats["pos"] += 1

        if "source" in ex:
            entry["source"] = ex["source"]
        if "author" in ex:
            entry["author"] = ex["author"]
        if "translationSource" in ex:
            entry["translationSource"] = ex["translationSource"]
        if "translationAuthor" in ex:
            entry["translationAuthor"] = ex["translationAuthor"]
        if w in cefr_map:
            entry["cefr"] = cefr_map[w]
            stats["cefr"] += 1

        items.append(entry)

    out_json.parent.mkdir(parents=True, exist_ok=True)
    json_text = json.dumps(items, ensure_ascii=False, separators=(",", ":"))
    out_json.write_text(json_text, encoding="utf-8")
    print(f"Wrote {out_json} ({len(items):,} words, {len(json_text.encode('utf-8')):,} bytes)")

    if offline_script:
        out_js = out_json.with_suffix(".js")
        out_js.write_text(f"globalThis.EIJUKU_WORDS = {json_text};\n", encoding="utf-8")
        print(f"Wrote {out_js} ({out_js.stat().st_size:,} bytes)")

    # Copy CMUdict LICENSE alongside data
    cmu_license_src = RAW_DIR / "cmudict-LICENSE.txt"
    cmu_license_dst = out_json.parent / "cmudict-LICENSE.txt"
    if cmu_license_src.exists():
        shutil.copyfile(cmu_license_src, cmu_license_dst)
        print(f"Copied {cmu_license_dst}")

    print(
        f"Coverage stats -> IPA: {stats['ipa']:,}, Translation: {stats['translation']:,}, "
        f"POS: {stats['pos']:,}, CEFR: {stats['cefr']:,}"
    )
    print("Sample entries (rank 1, 2001, 4501, 7001, 10000):")
    for idx in (0, 2000, 4500, 7000, 9999):
        it = items[idx]
        print(f"  #{idx+1}: {it['word']} [{it.get('ipa', '')}] ({it.get('pos', '')}) = {it['meaning'][:45]}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Build entrance exam vocabulary dataset.")
    parser.add_argument("output", type=Path, help="Output path for words.json")
    parser.add_argument(
        "--offline-script",
        action="store_true",
        help="Also generate words.js assigning globalThis.EIJUKU_WORDS",
    )
    args = parser.parse_args()
    return build_words(args.output, args.offline_script)


if __name__ == "__main__":
    raise SystemExit(main())
