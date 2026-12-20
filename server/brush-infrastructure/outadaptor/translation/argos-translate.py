"""Translate a JSON array of English text fragments using installed Argos models."""
import json
import sys

from argostranslate.translate import get_translation_from_codes


def main():
    segments = json.load(sys.stdin)
    translator = get_translation_from_codes("en", "zh")
    if translator is None:
        raise RuntimeError("Argos English-to-Chinese model is missing")
    unique = dict.fromkeys(segments)
    translations = {text: translator.translate(text) for text in unique}
    print(json.dumps([translations[text] for text in segments], ensure_ascii=False))


if __name__ == "__main__":
    main()
