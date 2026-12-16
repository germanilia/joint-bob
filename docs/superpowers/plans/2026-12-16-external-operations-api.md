# External Operations API implementation plan

The Joint Bob owner serves project-scoped automation definitions, runs, changes, and machine metrics. Contigos keeps its admin endpoint and user authorization.

- [ ] Test service authentication, project isolation, pagination, and conflicting or repeated edits against a disposable Joint Bob node.
- [ ] Add hashed bearer grants, bounded reads, and audited edits that share the scheduler's validation and save path.
- [ ] Connect the Contigos backend and verify the dashboard can read the same data and report the result of an edit.
- [ ] Carry repository and release verification through dev and production. Compare live reads, then retire the S3 write consumer and switch the publisher only after its other data and the Telegram digest have a verified source.
