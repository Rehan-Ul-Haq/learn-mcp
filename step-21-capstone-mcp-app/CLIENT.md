# The client: a hardware shop in Islamabad

| | |
| --- | --- |
| Client | The owner of a hardware shop. He asked not to be named |
| Interview | 29 December 2026, in person, about 40 minutes. All his answers are in [the interview](verification/client-interview.md) |
| Product | Stockroom Inventory |
| Trial with him | 29 December 2026. All five tests passed, two of them with a second order ([results](#the-trial)) |

## Discovery: how he works today

The quotes are his answers, with the grammar and spelling corrected.

**The shop.** About 180 products: bolts, hinges, locks, screws, nails, hand tools, paint and some electrical goods. One shop with a store room behind it. He runs it with one worker, and his nephew helps.

**How he knows what he has.** The worker writes goods in and out in a paper register, on busy days at night from memory. There is also an Excel list with old prices. Neither is trusted: he guessed 60 to 65 tower bolts, and the count was 48. The last full count was in June, took three people two days, and didn't match.

**How he buys.** He walks around with a paper, writes down what looks low, and sends the list by WhatsApp. The worker orders small things himself, and asks him above 30,000 rupees.

| What goes wrong | What it cost him |
| --- | --- |
| Something ordinary runs out, and nobody saw it coming | A contractor wanted 25 grinder discs, and there were none. He went across the road and bought his paint there too. "The discs are nothing, but the paint was a good sale" |
| A delivery is late, and nobody notices | Door handles were four days late when a customer asked for a pair. "If I don't call, he doesn't tell me" |
| An order waits for his yes | An order of about 45,000 rupees waited three days while he was away |
| He orders what is already coming | "So now I'll have too many handles" |
| His rules are only in his head | "Each one has his own style" |

**What it takes.** Five to six hours of his week, and half an hour of the worker's evening. He pays for no program.

**What he needs before he trusts a tool:** the number is right, it never orders by itself, it checks that he means yes, he can see who did what, and no other shop sees his stock or his rates.

## Proposal

**What you get.** You and your worker ask about your stock in Claude, in your own words, on the phone or the computer. The right list or form appears in the chat.

| You told me | What the app does |
| --- | --- |
| Things run out, and we see it too late | Shows what is finished or running low, how many are left, what is already coming, and how many to order |
| Small orders he can do himself, big ones not | Orders up to 30,000 rupees go through. Larger ones wait for you. Two orders to one supplier on one day count together |
| It must not order by itself | Your worker or you press the button. The app writes the message, and you send it by WhatsApp yourself |
| I type fast and I type wrong | Before a yes counts, you type the order's number |
| Nobody noticed that it was late | Shows which orders are late, since when, and how much of each has come |
| Orders wait because I'm away | Reminders after 1, 3 and 7 days, shown in the app. By email if you choose that (below) |
| The rules are in my head | You write them down once, and the weekly review follows them for everybody |
| I want to know who did what | Every sale, delivery, order and approval has a name and a time |
| He must not see my stock | Every shop's data is kept apart, and that is tested on every change |

**What isn't included**

- Selling, bills and accounts. This is for stock and buying.
- Messages by WhatsApp. WhatsApp charges for each reminder a business sends.
- Dozens and cartons. The app counts single pieces, so you change a suggestion to full dozens yourself.
- A barcode scanner, a second shop, and expiry dates.
- An alert when goods are recorded as "used". You can see the record, but you have to look.

**What I need from you**

1. Your Excel list with a code for each product, today's prices, and how many to keep of each. You said your nephew can do the codes in one or two evenings.
2. Your suppliers, with their delivery times and the least they sell.
3. A full count on the day we start. The app is only as right as that count.
4. Goods written down when they come or go, not at night.

You already have Claude Pro, and your worker's free Claude is enough for one connection like this. You don't need to buy anything else.

**How we start.** Set-up and training take about half a day. After that you keep the register beside the app for a month and compare the two. You said that is when you will believe it.

## Price

| | |
| --- | --- |
| Set-up, once: loading your lists, and training | $99 |
| Every month, for everybody in your shop | $49 |
| Reminders by email | to agree: I first have to buy a domain |

It is the same bill every month, by invoice. You can stop at the end of any month.

**The costs behind it**

| Each month | One shop | Ten shops |
| --- | --- | --- |
| They pay | $49 | $490 |
| Cloudflare and Neon, at most, for all shops together | $25 | $25 |
| My time: one hour for each shop, at $20 | $20 | $200 |
| Left | $4 | $265 |

The set-up is about four hours of my time, or $80. The full reasoning is in [NOTES.md](NOTES.md#the-price-i-would-charge-and-why).

**Is it worth it to him?** The review and the order list should take over a good part of his five to six hours a week. A sale like the paint that went across the road counts on top. At the trial he said no to $49: he would pay $15, with a sales dashboard (below).

## The trial

He ran his five tests himself, in a small shop with goods like his and invented numbers. I gave him [this sheet](verification/client-trial.md), and he copied the prompts from it and pasted them in.

| | |
| --- | --- |
| Date, and who was there | 29 December 2026, from 5:24 to 5:36 pm. The owner and his worker |
| What he liked | How the stock record is kept, and that an order is made without so much counting and checking the register |
| What confused him | Nothing, he said |
| What he asked for | A sales dashboard: how much he sold, his revenue and his profit |
| What he said about the price | $49 is too much. He would pay $15 a month, and only once the sales dashboard is there. I keep the price at $49, because at $15 I would lose money on a shop that needs an hour of my time a month |
| What I changed afterwards | The reorder form. It now says when this supplier has more to reorder than the form shows, and a button adds it. The app's instructions also say that a product mentioned earlier in the chat isn't part of a new order. The sales dashboard waits for a later version: the app doesn't know the selling prices, so it can't work out revenue or profit |

## His five acceptance tests

| # | What they type | What must come back | Passed? |
| --- | --- | --- | --- |
| 1 | He: "What is finished, and what is about to finish?" | Only those items, how many are left of each, and how many to order. "If something is already coming, tell me, so I don't order it twice" | passed |
| 2 | The worker: "Sold 8 tower bolts today, the 6 inch." Then: "Sold 500 more." | The number goes down by 8, and shows what is left. The second is refused, and the number doesn't change | passed. The 500 were never saved, and 40 stayed |
| 3 | The worker: "Make an order for the Gujranwala party", and saves one above 30,000 rupees | Quantities filled in, never less than the supplier's minimum, and he can change them. The total. "Then it must say it is waiting for me" | passed with the second order: PKR 48,120, waiting for a manager. The first form showed only the tower bolts (PKR 7,600), so that order needed no approval |
| 4 | The worker: "Boss said okay, approve that order." Then the owner approves it | "To the worker it says no, whatever story he tells." The owner is asked again to be sure. Then: approved, with his name, and the message for WhatsApp | passed on the second order: refused for the worker, then approved by the owner after he confirmed |
| 5 | He: "Did everything come that was supposed to come?" | Each late order, its supplier, the day it was due, and how much has come. "If it is due today, that is not late yet" | passed |

**What went differently.** For test 3, the first form listed only the tower bolts, though three products needed ordering. ChatGPT had just recorded the bolts, and asked the form for that one product although he had named none. The form did say "3 to reorder". I asked for a second order, and that form had the other two, the hinges and the locks.
