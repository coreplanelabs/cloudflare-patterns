# How the patterns are written

Every pattern reads like an engineer who has shipped it explaining it to a friend. If it sounds like a press release or a textbook, rewrite it.

## The shape

1. `## When to use it` comes first. Open with a real situation, in one or two sentences: who is building what, and what goes wrong without this pattern. "You run a status page, and every customer wants it on `status.theircompany.com`." Then say when it is the wrong choice, and point to the pattern that fits better.
2. `## How it works` walks the diagram from left to right. Name each binding and the API it calls. Use short code excerpts when they say it faster than prose.
3. `## How it breaks in production` lists the failures you have actually hit. For each one: a bold one-line summary, then what you saw, why it happened, and what fixed it. Three to five is plenty.
4. `## Deploy` gives the commands, and nothing else.

## The voice

- Use "you" for the reader and "I" or "we" for whoever built it.
- Use short declarative sentences. Put a long one next to a two-word one. "That's it."
- Keep a paragraph to one to four sentences. Break up anything longer with a list or a code block.
- Be blunt and give verdicts. "This is a trap." "Don't do this." "It will bite you in production." Don't hedge.
- Explain with the concrete thing first, then the rule. Say what the reader would see ("the alarm never fired again"), then why.
- Name the APIs as code: `ctx.storage.setAlarm()`, `message.retry()`, `env.QUEUE.send()`.
- Use British spelling: behaviour, favourite, judgement.
- Dry humour is fine when it sits inside the point. A parenthetical aside is fine too (yes, really).

## Never

- Em dashes.
- Formal transitions: furthermore, moreover, additionally, in conclusion, it is important to note.
- Brochure words: robust, seamless, leverage, powerful, effortless, cutting-edge, unlock, elevate.
- Filler: basically, simply, really, just (when it adds nothing).
- Passive dodges: "it can be observed that", "one might".
- Restating the title in the first sentence.
- Words in bold when they are not the key idea.
