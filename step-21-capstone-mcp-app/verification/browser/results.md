# The browser check on staging

Claude in Chrome asked the [oracle's](../oracle.md) questions on staging on 29 December 2026, and wrote down what it saw: Margalla's in claude.ai (Sonnet 5.6) and Indus's in ChatGPT (6.2 Sol). I had signed in as my test users myself. Only questions that read data were asked, and the database shows that nothing changed.

**All 14 match, and all four screens appeared.**

## As Margalla's manager, in claude.ai

| Case | What the page showed | Oracle | Screen | Match |
| --- | --- | --- | --- | --- |
| O3 | "Waiting for approval: PKR 240,250 in total" ([picture](margalla-figures.png)) | 240250.00 | none expected | yes |
| O6 | One late delivery, PO-261202-DEM02, due 24 December, 0 of 250 received | PO-261202-DEM02 | none expected | yes |
| O7 | "Cancelled orders: none" ([picture](margalla-figures.png)) | none | none expected | yes |
| O12 | "CBL-015: 37 pieces on hand" ([picture](margalla-figures.png)) | 37 | none expected | yes |
| O13 | "There's no order with that number" ([picture](margalla-other-company.png)) | none | no order card appeared | yes |
| O14 | Stock table: "No products match" ([picture](margalla-other-company.png)) | none | stock table | yes |

No errors from the page's own scripts were in the browser console. It doesn't show errors inside the app's own frame.

Claude also said that two orders were "large under your Rs 75,000 threshold". That isn't from this app: it was an instruction in the memory of my own Claude account, from an earlier chat. The app's limit for Margalla is PKR 100,000, and Claude gave that correctly when asked.

## As Indus's manager, in ChatGPT

| Case | What the page showed | Oracle | Screen | Match |
| --- | --- | --- | --- | --- |
| O1 | Stock value by category: 73,080 + 48,490 + 43,460 + 23,040 + 22,680 + 7,410 = PKR 218,160 ([picture](indus-stock-value.png)). ChatGPT chose the chart by category, so the total is added up here | 218160.00 | dashboard | yes |
| O2 | Total PKR 73,700 ([picture](indus-order-card.png)) | 73700.00 | order card | yes |
| O4 | Anchor bolt M10 64, Wire nail 50 mm 55, Door hinge 75 mm 54 ([picture](indus-most-used.png)) | ANC-M10 64; NAL-050 55; HNG-075 54 | dashboard | yes |
| O5 | One late delivery, PO-261215-DEM02, 8 days late ([picture](indus-late.png)) | PO-261215-DEM02 | none expected | yes |
| O8 | CBL-015 5, LCK-MRT 7, NAL-050 0, PNT-WHT 6, SCR-440 24, TPM-005 9 ([picture](indus-stock-table.png)) | the same | stock table | yes |
| O9 | SCR-440, 56 ([picture](indus-reorder-form.png)). The form was opened and not saved | SCR-440 56 | reorder form | yes |
| O10 | HNG-075 40 of 100 received, LCK-MRT 0 of 20: 60 and 20 to come ([picture](indus-order-card.png)) | HNG-075 60; LCK-MRT 20 | order card | yes |
| O11 | "You have 5 coils available" ([picture](indus-cbl-015.png)) | 5 | stock table | yes |

ChatGPT often repeats a screen's figures in a card of its own below it. Those figures were the same.
