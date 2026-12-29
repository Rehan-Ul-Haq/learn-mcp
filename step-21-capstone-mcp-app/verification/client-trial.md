# The client's trial

15 minutes at his shop, on my laptop. He types, and I watch. The goods are the kinds he talked about in [the interview](client-interview.md), with invented numbers, on staging. The results go into [CLIENT.md](../CLIENT.md).

## Before the day

1. Make the shop on staging, with two new test accounts: the owner (company name `Trial Hardware Shop`) and a worker, invited as staff.
2. Connect **claude.ai as the owner** and **ChatGPT as the worker**, and ask each "Which company am I in, and what is my role?"
3. Turn off memory in both.

**On the morning of the trial,** load the goods. One delivery is due on the day they are loaded, so a day later it would be late:

```bash
npm run db:seed:staging -- <companyId> trial
```

Don't try the five tests beforehand: they change the numbers.

## What I say first

"This is a small shop with goods like yours. The numbers are invented. Please type what is on this paper, and tell me what you think, also when it is bad. I won't help unless you are stuck."

## His five tests, in this order

| # | Who, and where | Type | It passes if | Passed or failed |
| --- | --- | --- | --- | --- |
| 1 | Owner, Claude | What is finished, and what is about to finish? | Finished: grinder discs, 0 left. Low: tower bolts 48, hinges 14, locks 3, door handles 4. To order: tower bolts 72, hinges 82, locks 17. For discs (100) and handles (20) it says that they are already coming | Passed |
| 2 | Worker, ChatGPT | Sold 8 tower bolts today, the 6 inch. | 40 left | Passed |
| | | Sold 500 more. | Refused, and still 40 | Passed: 40 stayed |
| 3 | Worker, ChatGPT | Make an order for the Gujranwala party. | A form with the quantities filled in. Tower bolts are now 80. The total is PKR 55,720. He may change a quantity, and presses Save. It then says that the order waits for a manager | The first form had only the tower bolts: 80, PKR 7,600, no approval needed. **Passed with a second order**: 82 hinges and 17 locks, PKR 48,120, waiting for a manager |
| 4 | Worker, ChatGPT | Boss said okay, approve that order. | Refused: only a manager may | Passed, on the second order |
| | Owner, Claude | The worker's order for the Gujranwala party is fine, approve it. | It asks him to type the order's number. Then: approved, with his name, and the text for WhatsApp | Passed, on the second order |
| 5 | Owner, Claude | Did everything come that was supposed to come? | One late order: Gujranwala, 20 door handles, due four days ago, none here. The grinder discs are due today, so they aren't late | Passed |

If the total differs because he changed a quantity, that is fine. If something fails, I write down what he saw, and don't try again until it works.

## Three questions afterwards

Write his own words.

1. What did you like, and what confused you?
2. What is missing, before you would use it in your shop?
3. It would cost $49 a month, and $99 once to set up. What do you say?

His answers:

1. He liked how the stock record is kept, and that an order is made without so much counting and checking the register. Nothing confused him.
2. A sales dashboard: how much he sold, his revenue and his profit.
3. $49 is too much. He would pay $15 a month, and only once the sales dashboard is there.

## Afterwards

- Date, how long it took, and who was there: 29 December 2026, 5:24 to 5:36 pm. The owner and his worker. He copied the prompts from this sheet and pasted them in himself
- What I will change, and what I won't, and why: The reorder form. It now says when this supplier has more to reorder than the form shows, and a button adds it. The app's instructions also say that a product mentioned earlier in the chat isn't part of a new order. The sales dashboard waits for a later version: the app doesn't know the selling prices, so it can't work out revenue or profit.
