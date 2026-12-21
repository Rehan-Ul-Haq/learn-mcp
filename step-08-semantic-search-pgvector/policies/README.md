# Sample sales policies

Short sales policies for the two demo companies, loaded by `npm run embed`
(scripts/embed.ts). They are invented for this bootcamp.

- `indus/`: Indus Traders, a food and household goods distributor.
- `margalla/`: Margalla Supplies, an office supplies distributor.

Each file is one document: a `# Title` line, then numbered rules, one per
line. Each rule becomes one passage, cited by its file and line number, so
keep every rule on a single line, and after an edit run `npm run embed` again.
The discount limits differ on purpose: a new Indus customer may get at most
5% off, a new Margalla customer up to 10%.
