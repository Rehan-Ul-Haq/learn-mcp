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

## What I tell them first

I send this before the day, and say it again at the start:

> I'm building a tool that helps small shops keep track of their stock and order from their suppliers. Before I finish it, I want to learn how you do this today. I'm not selling anything today, and you don't need to know anything about computers. There are no right answers: "we just remember it" is a good answer. Please tell me what really happens in your shop, also when it goes wrong. It takes 30 minutes.

**Who is who, if they ask.** Stockroom is the software company I build for. It is made up, for my course. **The person I interview is a shop that would use the tool.** So I ask about their shop, not about Stockroom.

## How I ask

- **I say what the talk is for, but not what the app can do, until question 18.** Otherwise they tell me what they think I want to hear.
- **I ask about the last time, not about "usually".** That gets facts instead of guesses.
- **If a question isn't clear, I read the line under it.** I don't suggest an answer.
- **I write their own words**, in the language they used, with a translation. Not my summary.
- **After an answer, I wait.** Then I ask "What happened next?"
- No figures or names that they don't want in public.

## The questions

The questions in **bold** are the ones to keep if time is short.

### 1. Your stock today (0 to 8 minutes)

1. **Pick one thing you sold this week. How would you find out how many you have left?**
   *I mean: do you look at the shelf, in a notebook, in a file, or ask somebody? Please show me.*
2. What do you sell, and about how many different products?
   *Is anything sold by the metre or by weight? Does anything have an expiry date?*
3. Where do you keep your goods?
   *One room, or also a second shop or a store somewhere else?*
4. **When goods come in or go out, who writes it down, and when?**
   *What happens when nobody writes it down?*
5. When did you last count everything on the shelves?
   *Was the count the same as what you had written down?*

Their words:

### 2. Buying from suppliers (8 to 17 minutes)

6. **Tell me about the last time you ordered goods from a supplier. How did you decide what to buy, and how many?**
   *Please start at the beginning: what made you think "I have to order"?*
7. If somebody else in the shop had ordered that day, would they have bought the same?
8. **Before an order goes out, does anybody have to say yes to it?**
   *Who? Also for a small order? From what amount?*
9. When that person orders something, does anybody check it?
10. Say your worker wants to order 50 pieces, and you haven't said yes yet. When you think about your stock, do you already count those 50 as coming?
11. How do you send the order to the supplier?
    *By phone, WhatsApp, email, or do you go there?*

Their words:

### 3. When something went wrong (17 to 23 minutes)

12. **When did a customer last want something that you had run out of? What happened?**
13. **When did goods from a supplier last come late? How did you notice?**
14. Did an order ever have to wait because the person who says yes was busy? How long?
    *How would you have liked to be reminded?*
15. Do you keep a list of your products somewhere, in a file or a notebook? About how many lines?

Their words:

### 4. The tool (23 to 30 minutes)

16. Do you or your workers use ChatGPT or Claude? On a phone or a computer? The free one, or a paid plan? Which?
17. Is there anything a new worker should not be able to see or do?
18. **Now I tell you what the tool does: you ask about your stock in ChatGPT or Claude, in your own words, and it shows you what is running low and helps you order it. What would it have to do right, before you would trust it with your shop?**
19. **Imagine that you have it in front of you. What are five things you would ask it or do with it, to see whether it works?**
    *For each one: what would you type, and what answer would you expect?*
20. What does keeping track of stock cost you today?
    *Money for a program, or hours each week.*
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
