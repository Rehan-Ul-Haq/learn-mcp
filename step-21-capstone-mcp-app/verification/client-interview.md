# The client interview

30 minutes with a person who really runs or works in a stockroom. Their answers check my design, and what they say must work becomes the acceptance tests, `CLIENT.md` and the [oracle](oracle.md).

> **Not held yet.** Every answer below is empty until I have talked to them.

| | |
| --- | --- |
| Date and length | |
| Who (name, or how they want to be described) | |
| Their job, and what the business sells | |
| May I use the name of the person and the business? This repo is public | |
| May I record the sound, for my own notes? | |

## How I ask

- **Ask about the last time, not about "usually".** "Tell me about the last order you sent" gets facts. "Do you often order late?" gets a guess.
- **Don't show or describe the app before minute 25.** After that, they are polite about it.
- **Write their own words**, in the language they used, with a translation. Not my summary.
- **After an answer, wait.** The next sentence is often the useful one. Then ask "What happened next?"
- No figures or names that they don't want in public.

## The questions

The questions in **bold** are the ones to keep if time is short.

### 1. How it works today (0 to 8 minutes)

1. **Show me how you find out how many you have of one product. Pick one you sold this week.**
2. What do you sell, and roughly how many different products? Do any come in metres, kilos or boxes, or have an expiry date?
3. Where is the stock kept: one place, or more?
4. **Who writes down what comes in and goes out, and when? What happens if they forget?**
5. When did you last count the shelves? How far off was the record?

Their words:

### 2. Buying (8 to 17 minutes)

6. **Tell me about the last order you sent to a supplier. How did you decide what to buy, and how many?**
7. If somebody else had done it that day, would they have ordered the same things?
8. **Who has to say yes before an order goes out? Is there an amount below which nobody asks?**
9. Does that person also place orders? Who checks those?
10. Something is ordered, but nobody has said yes to it yet. Do you count it as coming?
11. How does the order reach the supplier: WhatsApp, a call, an email?

Their words:

### 3. When it goes wrong (17 to 23 minutes)

12. **Tell me about the last time you ran out of something a customer wanted. What did it cost you?**
13. **Tell me about the last delivery that came late. How did you find out, and when?**
14. When did an order last wait for a yes? For how long? How would you have liked to be told?
15. Is there a list or a spreadsheet you would have to bring along? How many rows?

Their words:

### 4. The product (23 to 30 minutes)

16. Do you or your staff use ChatGPT or Claude? On a phone or a computer?
17. What should a new worker never be able to do or see?
18. **Now I say in one sentence what the app does: "You ask about your stock in ChatGPT or Claude, and it shows you what is low and helps you order it." Then: what would it have to do, before you would trust it with your stock?**
19. **Give me five things you would try yourself, to see whether it works. What would you type, and what should come back?**
20. What do you pay for now to do this, in money or in hours a week?
21. May I come back and let you try it, for about 20 minutes? When?

Their words:

## The five acceptance tests

From question 19, in their words. If they give a wish ("it should be quick"), I ask: "How would you see that it worked?"

| # | What they would type or do | What must come back | Oracle case |
| --- | --- | --- | --- |
| 1 | | | |
| 2 | | | |
| 3 | | | |
| 4 | | | |
| 5 | | | |

## What it says about my design

I fill this in on the same day. "No" isn't a failure: it is what the interview is for.

| What I assumed | Question | Were they the same? | What changes |
| --- | --- | --- | --- |
| Whole units, found by a code, no expiry dates | 2 | | |
| One place | 3 | | |
| A manager says yes above an amount, and each company sets it | 8 | | |
| A manager may say yes to their own order, and the record shows it | 9 | | |
| An order that waits for a yes counts as coming | 10 | | |
| Staff send the order themselves, and the app writes the text | 11 | | |
| Orders get stuck and deliveries come late without anybody noticing (reason for the reminders) | 13, 14 | | |
| A reminder inside the app is enough until there is email | 14 | | |
| Everybody does the weekly order differently (reason for the skills) | 6, 7 | | |
| Up to about 200 rows to bring along | 15 | | |
| A monthly invoice | 20 | | |

If questions 13 and 14 show no need for the reminders, or questions 6 and 7 no need for the skills, that extra has lost its reason. I decide then whether to drop it or replace it, and write why in `NOTES.md`.
