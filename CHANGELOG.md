# Changelog

## [2.4.1](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v2.4.0...v2.4.1) (2026-12-25)


### Bug Fixes

* one unreadable line no longer throws away a whole lesson ([132071e](https://github.com/AvdienkoSergey/modelpact-workbench/commit/132071eed6a9d89e4429441ba0c4266806b0bc55))
* one unreadable line no longer throws away a whole lesson ([76b4f9c](https://github.com/AvdienkoSergey/modelpact-workbench/commit/76b4f9c800ed2c3efaee7e60912c2f5b5d5bb11d))

## [2.4.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v2.3.0...v2.4.0) (2026-12-24)


### Features

* /open brings back the lesson a note was written in ([9936374](https://github.com/AvdienkoSergey/modelpact-workbench/commit/99363744bf231eac9e140c35f3ca0e22f2e26b6b))
* /open brings back the lesson, and leaving asks before adding to a note ([9bd12da](https://github.com/AvdienkoSergey/modelpact-workbench/commit/9bd12dabf19ce5a1d18aeb2b9061882590cef4d6))
* ask before adding the last turns to the open note ([65edb40](https://github.com/AvdienkoSergey/modelpact-workbench/commit/65edb40a8513fc4900459b7dff874198e3bee6e4))

## [2.3.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v2.2.0...v2.3.0) (2026-12-24)


### Features

* ask for the title of a new note, and suggest one that says something ([507d07f](https://github.com/AvdienkoSergey/modelpact-workbench/commit/507d07f05f01ca204c6f4e6ba44129968a8ea8f8))
* ask for the title of a new note, and suggest one that says something ([adca31e](https://github.com/AvdienkoSergey/modelpact-workbench/commit/adca31ecdacb90d6a3f8dcd1eabd28d87b4ee556))

## [2.2.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v2.1.0...v2.2.0) (2026-12-24)


### Features

* /course new replaces a course, the old one moves to an archive ([c9ff328](https://github.com/AvdienkoSergey/modelpact-workbench/commit/c9ff328dbe16df7981a14e0c45278607c9f62866))
* /course new replaces a course, the old one moves to an archive ([c2e6f18](https://github.com/AvdienkoSergey/modelpact-workbench/commit/c2e6f187a8508be1d62dacdb2fd4fe38023c5133))

## [2.1.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v2.0.0...v2.1.0) (2026-12-24)


### Features

* a task check has to reject a typical wrong solution ([d0a5c38](https://github.com/AvdienkoSergey/modelpact-workbench/commit/d0a5c385ce7c4f960d0e1116daa6d15b79555ee9))
* Claude writes lessons with experiments, the program runs them first ([af6a533](https://github.com/AvdienkoSergey/modelpact-workbench/commit/af6a533f73199dc5857a00cb072de8113edda9c4))
* Claude writes lessons with experiments, the program runs them first ([8be1622](https://github.com/AvdienkoSergey/modelpact-workbench/commit/8be16228dcd2a131572e841f0871b2f13e01286d))


### Bug Fixes

* the reviewer reads a corrected lesson again, authors get no teacher rules ([b0bb0e4](https://github.com/AvdienkoSergey/modelpact-workbench/commit/b0bb0e4fecf3027255896acda55bca800fd38db6))


### Refactoring

* clean up what the removed commands left behind ([d1c469a](https://github.com/AvdienkoSergey/modelpact-workbench/commit/d1c469aed22e61b6c4a19c29a473a74e71c524b2))
* clean up what the removed commands left behind ([ec0179b](https://github.com/AvdienkoSergey/modelpact-workbench/commit/ec0179b60ae7d4b16a53e58130b7195be52d5efa))

## [2.0.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.35.0...v2.0.0) (2026-12-24)


### ⚠ BREAKING CHANGES

* /notes, /note, /index, /ctx, /search, /drop and /review no longer exist. `modelCheck.reviewerCases`, `reviewAnswer`, `reviewWithModel`, `judgeRecompute`, `replaceFragmentNumbers`, `findFragmentPages`, `isCalculated`, `Workbench.rules()`, `toolNames()`, `toolsEnabled` and `rulesCost()` are removed; `Checker` describes a cloud link only and `fixCitations` returns the text.
* the modules kb/graph, kb/graph-build, kb/graph-review, review-note, ghostty and platform/ghostty are gone. Tables of contents live in kb/toc-store, slug and norm in kb/slug. SubjectLibrary has no topicExample and goalExample, DocumentAttachment has no origin, the model has no graph_plan tool. WB_REVIEW_MODEL, WB_REVIEW_TIMEOUT and WB_GHOSTTY_HINT are no longer read.

### Features

* drop the chat commands a simple user does not need ([addc949](https://github.com/AvdienkoSergey/modelpact-workbench/commit/addc94949988be3900ad2177fe00f200cd4bb295))
* drop the commands that lost their purpose ([866bac8](https://github.com/AvdienkoSergey/modelpact-workbench/commit/866bac8e7af2f24787d740eb29479b6d973d1bd3))

## [1.35.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.34.0...v1.35.0) (2026-12-24)


### Features

* /course new and /course edit take a ready plan from a file ([dea2d20](https://github.com/AvdienkoSergey/modelpact-workbench/commit/dea2d20526e21212a546f8de3453a7a93125b20c))
* compose a course from a ready plan, offer load_skill while there are skills ([13c737d](https://github.com/AvdienkoSergey/modelpact-workbench/commit/13c737d992bdb0648aea7fec9893caafab2af1ad))


### Bug Fixes

* offer load_skill on every turn while there are skills to load ([72ec9ee](https://github.com/AvdienkoSergey/modelpact-workbench/commit/72ec9eee297ed8d007280201ddb6c162566a9f1f))

## [1.34.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.33.0...v1.34.0) (2026-12-24)


### Features

* courses for every subject: programs, lessons and a teacher in the chat ([0e81c5c](https://github.com/AvdienkoSergey/modelpact-workbench/commit/0e81c5cbb0ebefa64312c5a5660e66ade23ce7de))
* courses for every subject: programs, lessons and a teacher in the chat ([45740fd](https://github.com/AvdienkoSergey/modelpact-workbench/commit/45740fdc58edff70fd4623f62153bc89ef5bc123))
* judge the person's claim first, copy numbers from books literally ([1d86bfb](https://github.com/AvdienkoSergey/modelpact-workbench/commit/1d86bfbd55801f01222457090c2af31cdce39a19))


### Bug Fixes

* check a new program against the pages, read PDFs with unmapped glyphs whole ([d9210f0](https://github.com/AvdienkoSergey/modelpact-workbench/commit/d9210f046304b1e9f8b0061ba0c6cbfb35728676))
* **deps:** take modelpact-orchestrator 1.3.5, long answers survive a dropped connection ([9a6856e](https://github.com/AvdienkoSergey/modelpact-workbench/commit/9a6856eb900026f5321ee6fe03840d1dad5f14b4))

## [1.33.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.32.0...v1.33.0) (2026-12-23)


### Features

* **subject:** let the subject answer a message inside the same conversation ([39956c4](https://github.com/AvdienkoSergey/modelpact-workbench/commit/39956c47507a702ffed6ed16b2565ea5f9b48473))
* **subject:** let the subject answer a message inside the same conversation ([dbfa9f1](https://github.com/AvdienkoSergey/modelpact-workbench/commit/dbfa9f1f94861dc7a2ecf6bca11f0c93435ebcff))

## [1.32.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.31.0...v1.32.0) (2026-12-23)


### Features

* **chat:** ambiguous notation is not guessed, and conclusions in words are counted ([781ca48](https://github.com/AvdienkoSergey/modelpact-workbench/commit/781ca48e9913e005d759bf07690e4f55d1896764))
* **chat:** ambiguous notation is not guessed, and conclusions in words are counted ([c66bd6e](https://github.com/AvdienkoSergey/modelpact-workbench/commit/c66bd6ee77ace91da8b4aeb8df5241a3fcce43fe))

## [1.31.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.30.0...v1.31.0) (2026-12-23)


### Features

* **library:** read .sql files ([a47ce15](https://github.com/AvdienkoSergey/modelpact-workbench/commit/a47ce15e47c6a1874173ffdea2d980e6fefc5eec))
* **library:** read .sql files ([df063a5](https://github.com/AvdienkoSergey/modelpact-workbench/commit/df063a51cdbdfb9f7c3eb565ffb1b0e5397159f1))

## [1.30.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.29.0...v1.30.0) (2026-12-23)


### Features

* **chat:** calculation tasks have their formulas checked, not only the result ([195bb23](https://github.com/AvdienkoSergey/modelpact-workbench/commit/195bb2363900ef0c2fd272eca629b4ca98c29f8b))
* **chat:** calculation tasks have their formulas checked, not only the result ([6844eed](https://github.com/AvdienkoSergey/modelpact-workbench/commit/6844eeddefeea552ab9a941e5afdd4b520e30b89))

## [1.29.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.28.0...v1.29.0) (2026-12-23)


### Features

* **chat:** calculation tasks are recounted by code and solved again by the layers ([5888ed7](https://github.com/AvdienkoSergey/modelpact-workbench/commit/5888ed749936a96c815bb3ca28ff78c52d8490e2))
* **chat:** calculation tasks are recounted by code and solved again by the layers ([028f7b7](https://github.com/AvdienkoSergey/modelpact-workbench/commit/028f7b7f90ad3b8dbcc4e204e91577ba5d97322d))

## [1.28.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.27.0...v1.28.0) (2026-12-22)


### Features

* **chat:** powers in formulas are printed as 10^18 ([b270caa](https://github.com/AvdienkoSergey/modelpact-workbench/commit/b270caac8750af112e8d754c281fba0c5e27b7e9))
* **chat:** whole corrections, readable formulas, no copied instruction ([9c363c3](https://github.com/AvdienkoSergey/modelpact-workbench/commit/9c363c3f3fdc75d1ef75a155e60569a8e968d8f9))


### Bug Fixes

* **chat:** Ctrl and Alt shortcuts work in the Russian keyboard layout ([25e98d2](https://github.com/AvdienkoSergey/modelpact-workbench/commit/25e98d2a4d244c7c43e4b2b1d0966041818d0ff7))
* **chat:** fractions and roots with powers inside are readable ([208d3c4](https://github.com/AvdienkoSergey/modelpact-workbench/commit/208d3c480906701a0b076d32fc593c9cbd750003))
* **chat:** multi-line pasted text can be erased to the very beginning ([effed17](https://github.com/AvdienkoSergey/modelpact-workbench/commit/effed17555647a057a6683d5c08726058327336c))
* **chat:** multi-line pasted text can be erased to the very beginning ([deb11f3](https://github.com/AvdienkoSergey/modelpact-workbench/commit/deb11f31546939846d7ece5f1c4966aadd8ab4a0))
* **chat:** the end of a background correction no longer disappears ([3cc2bd3](https://github.com/AvdienkoSergey/modelpact-workbench/commit/3cc2bd3ee4d2fa132252d2281119a01ca7914873))
* **rules:** the model asks to save a note instead of copying its instruction ([43d2a31](https://github.com/AvdienkoSergey/modelpact-workbench/commit/43d2a31d3ecd214dd652478d5516900dd7e2317f))


### Refactoring

* review the code of PRs 75, 77, 79 and 81 against good-code ([0f4e1ba](https://github.com/AvdienkoSergey/modelpact-workbench/commit/0f4e1ba1ef8a200d400380e0e5cab5f867224500))
* review the code of PRs 75, 77, 79 and 81 against good-code ([b78e925](https://github.com/AvdienkoSergey/modelpact-workbench/commit/b78e9257bba71cc2efebdedb1f2a61d6840f1e59))

## [1.27.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.26.0...v1.27.0) (2026-12-22)


### Features

* **notes:** /del prints the note after deleting and asks whether to roll back ([53a5b70](https://github.com/AvdienkoSergey/modelpact-workbench/commit/53a5b70204aaf932fe65333998fd95cedacd5699))
* **notes:** /del prints the note after deleting and asks whether to roll back ([b4c52e8](https://github.com/AvdienkoSergey/modelpact-workbench/commit/b4c52e8c3a48227fea6cb75bb4e2076c612e948d))

## [1.26.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.25.0...v1.26.0) (2026-12-22)


### Features

* **notes:** /del deletes turns and summaries from a note by their numbers ([e03ba94](https://github.com/AvdienkoSergey/modelpact-workbench/commit/e03ba94d0c6c6b4341140698e8858ca0487463bd))
* **notes:** /del deletes turns and summaries from a note by their numbers ([2c3fad8](https://github.com/AvdienkoSergey/modelpact-workbench/commit/2c3fad8c841a4ac5371108775c553dfa404fd430))


### Build System

* **deps:** bump the dependencies group with 6 updates ([aabca68](https://github.com/AvdienkoSergey/modelpact-workbench/commit/aabca68966c2dfe02118ac525a9679e06347de08))
* **deps:** bump the dependencies group with 6 updates ([979705c](https://github.com/AvdienkoSergey/modelpact-workbench/commit/979705c091c18f08bd51160e32998335acdc7c42))

## [1.25.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.24.1...v1.25.0) (2026-12-16)


### Features

* **chat:** Shift+Enter inserts a new line, paste stays one question ([a088c1b](https://github.com/AvdienkoSergey/modelpact-workbench/commit/a088c1b20463b028a71df5ba7c2da34fde25144a))
* **chat:** Shift+Enter, Alt+Enter and Ctrl+J insert a new line; paste stays one question ([32e37a7](https://github.com/AvdienkoSergey/modelpact-workbench/commit/32e37a7c4779c371020040713ef9fa11cdaebfe3))


### Documentation

* **readme:** format the multi-line input section ([f67e750](https://github.com/AvdienkoSergey/modelpact-workbench/commit/f67e750f9b907c3bf21404d56758214eddf36e96))

## [1.24.1](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.24.0...v1.24.1) (2026-12-16)


### Bug Fixes

* **side:** the requests block no longer disappears below the window or in a panel left from an older wb ([13bc613](https://github.com/AvdienkoSergey/modelpact-workbench/commit/13bc6135c8c9439019dac66555ff00606f3fa273))
* **side:** the requests block no longer disappears below the window or in a panel left from an older wb ([e7fc187](https://github.com/AvdienkoSergey/modelpact-workbench/commit/e7fc1877d480d2fd732cd570fccab1a8f79d2c82))

## [1.24.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.23.0...v1.24.0) (2026-12-16)


### Features

* **rag:** three-level grading keeps 'partly' fragments ([9060b08](https://github.com/AvdienkoSergey/modelpact-workbench/commit/9060b08de6e853e5c4dfbe1c0e6bf3dfc7df0425))
* **rag:** three-level grading keeps 'partly' fragments, wb bench lists dropped pages ([147688d](https://github.com/AvdienkoSergey/modelpact-workbench/commit/147688d22d20261cec289edfcebd711c61cb7f8b))
* **side:** a "Requests" block shows the model request queue as it happens ([826d7ba](https://github.com/AvdienkoSergey/modelpact-workbench/commit/826d7ba9ab43da55c1aba298c030516c01ef0ffa))
* **side:** a "Requests" block shows the model request queue as it happens ([95ae558](https://github.com/AvdienkoSergey/modelpact-workbench/commit/95ae5584d43c5f48522d589210edeb7b4edf70c9))

## [1.23.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.22.0...v1.23.0) (2026-12-16)


### Features

* **quality:** book check uses the chat model by default ([5be9046](https://github.com/AvdienkoSergey/modelpact-workbench/commit/5be9046eebd8f0b5d00ca5c4d812fc038440e5ac))
* **quality:** the book check uses the chat model by default instead of haiku ([c856bd5](https://github.com/AvdienkoSergey/modelpact-workbench/commit/c856bd56b5ac090a7d74efc687f2097b1b502350))
* **rag:** grade library hits before the answer (CRAG) ([fd31f24](https://github.com/AvdienkoSergey/modelpact-workbench/commit/fd31f249e8e76583129645e1b702e19d3ed658bc))
* **rag:** the chat model grades each library hit before the answer (CRAG) ([5111122](https://github.com/AvdienkoSergey/modelpact-workbench/commit/511112222a0b11ba7c8b0a174853c76367cf0685))

## [1.22.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.21.0...v1.22.0) (2026-12-16)


### Features

* **bench:** --found takes the 'no' page from library search ([5ca5dd8](https://github.com/AvdienkoSergey/modelpact-workbench/commit/5ca5dd89a78cbc35e115d149f7b91dc3359b3805))
* **bench:** --found takes the 'no' page from library search, as the chat does ([84d82f2](https://github.com/AvdienkoSergey/modelpact-workbench/commit/84d82f2c66dc20633797e5585a51293a5cf3fe8d))

## [1.21.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.20.0...v1.21.0) (2026-12-16)


### Features

* **bench:** wb bench --found — haiku vs gemma once vs gemma ×3 ([fa794ce](https://github.com/AvdienkoSergey/modelpact-workbench/commit/fa794cefc4f41c9a9c83edfd36ad2eb1746d1d69))
* **bench:** wb bench --found compares the cloud checker with the chat model once and with a 3-vote majority ([1299d90](https://github.com/AvdienkoSergey/modelpact-workbench/commit/1299d90a39d524064aca92afb90289a97c8cc91d))


### Bug Fixes

* **check:** book check sees the person's question ([81afbbb](https://github.com/AvdienkoSergey/modelpact-workbench/commit/81afbbb4dd6da4d78cb916bc494a160675f4410f))
* **check:** the book check sees the person's question, so a sentence without its subject is judged by what was asked ([3404ddf](https://github.com/AvdienkoSergey/modelpact-workbench/commit/3404ddf7e441f3afacf5106b6db439a7bbb41a5b))

## [1.20.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.19.1...v1.20.0) (2026-12-15)


### Features

* **check:** numbers with a book reference are checked against what the fragment says, and the answer is fixed from the right page ([9515af8](https://github.com/AvdienkoSergey/modelpact-workbench/commit/9515af8cbed9a698ba744f594b2cf136f822c0ed))
* **check:** numbers with a book reference are checked against what the fragment says, and the answer is fixed from the right page ([10bea78](https://github.com/AvdienkoSergey/modelpact-workbench/commit/10bea7881cb329b4730b93afba99f071572e6d02))

## [1.19.1](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.19.0...v1.19.1) (2026-12-15)


### Bug Fixes

* **chat:** deliver a background answer check to its own note, not the open one ([4850879](https://github.com/AvdienkoSergey/modelpact-workbench/commit/4850879726d969dd45613a39fb73e4489f719811))
* **chat:** фоновая проверка ответа ложится в свой конспект, а не в открытый ([42b781e](https://github.com/AvdienkoSergey/modelpact-workbench/commit/42b781eece832ac9e87f6245e76072d66c6f7b7a))

## [1.19.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.18.0...v1.19.0) (2026-12-15)


### Features

* **bench:** named task sets for wb bench --set ([a320dfa](https://github.com/AvdienkoSergey/modelpact-workbench/commit/a320dfa20fa2a6fa22625424bed18d563ac54a0c))
* **bench:** named task sets for wb bench --set ([8d35494](https://github.com/AvdienkoSergey/modelpact-workbench/commit/8d3549453c19a783c5a980eafd8d8acc25f83a09))

## [1.18.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.17.0...v1.18.0) (2026-12-15)


### Features

* **chat:** layers tell «imprecise» from «wrong»; refuted numbers get fixed right away ([7145bbd](https://github.com/AvdienkoSergey/modelpact-workbench/commit/7145bbdb5f32cdec0109ba32bd9a5aa2c07ae072))

## [1.17.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.16.0...v1.17.0) (2026-12-15)


### Features

* **chat:** whole pages only for book facts; cut the offer tail by code ([a0f430e](https://github.com/AvdienkoSergey/modelpact-workbench/commit/a0f430ee96e1b986b27234e9f6059333e94acde9))

## [1.16.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.15.0...v1.16.0) (2026-12-15)


### Features

* **search:** add the start of the next book page; bench keeps layer details ([19a678c](https://github.com/AvdienkoSergey/modelpact-workbench/commit/19a678c78b77958e47ef6eb05f8822bfa42d8c19))

## [1.15.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.14.0...v1.15.0) (2026-12-15)


### Features

* **chat:** whole book pages for fact questions; layers in wb bench; cloud layers get narrow requests ([1425405](https://github.com/AvdienkoSergey/modelpact-workbench/commit/1425405bd0c85d0e4c68925cfbd912a808fb5fcb))

## [1.14.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.13.0...v1.14.0) (2026-12-15)


### Features

* **chat:** mark numbers from the model's general knowledge under the answer, on screen and in the note ([4730fb1](https://github.com/AvdienkoSergey/modelpact-workbench/commit/4730fb1abae61ddf59ca9d0092079d5380e885ca))
* **chat:** question signals switch turn rules; configurable clarification layers check unsourced numbers ([1afed92](https://github.com/AvdienkoSergey/modelpact-workbench/commit/1afed923b61de0ac567c46895f984ec9cb2ca5b0))
* **rules:** answer examples in rules.md (вид: образец), and count «Хочешь…?» tails in wb bench ([f3a22e6](https://github.com/AvdienkoSergey/modelpact-workbench/commit/f3a22e608284f79f84b4220fd151e5f46002efae))
* **rules:** answer examples in rules.md (вид: образец), and count «Хочешь…?» tails in wb bench ([bc53437](https://github.com/AvdienkoSergey/modelpact-workbench/commit/bc5343784cf59cfb467cf9eb5a6a7fb52c14209c))


### Bug Fixes

* **cites:** ask the page check in one word again; keep the JSON quote check only in wb bench --cites ([ba1a518](https://github.com/AvdienkoSergey/modelpact-workbench/commit/ba1a518fc953bca01a43c184f31714143991dd5e))
* **cites:** ask the page check in one word again; keep the JSON quote check only in wb bench --cites ([9cf28ba](https://github.com/AvdienkoSergey/modelpact-workbench/commit/9cf28babe0a90f19bc09aa933483abf417fa6cbf))

## [1.13.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.12.0...v1.13.0) (2026-12-15)


### Features

* **cites:** check a citation with a JSON schema and a quote from the… ([ebcfc1d](https://github.com/AvdienkoSergey/modelpact-workbench/commit/ebcfc1d57865e017e85e32314862857dace44a78))

## [1.12.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.11.0...v1.12.0) (2026-12-15)


### Features

* **bench:** list the numbers without a source, and count numbers from turn rules as sourced ([0e50e9f](https://github.com/AvdienkoSergey/modelpact-workbench/commit/0e50e9fc41b28b1011e85e0637ded1ae7e254faf))
* **bench:** list the numbers without a source, and count numbers from turn rules as sourced ([16723c5](https://github.com/AvdienkoSergey/modelpact-workbench/commit/16723c523ca3648658e9f885f40e33fbeb742b07))

## [1.11.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.10.1...v1.11.0) (2026-12-15)


### Features

* **chat:** give the model only the tools that match the question, picked by embeddings from the subject and the core ([c0fffb6](https://github.com/AvdienkoSergey/modelpact-workbench/commit/c0fffb6f1ce10c4d6f44fe5249cd85f1533f01a0))
* **chat:** give the model only the tools that match the question, picked by embeddings from the subject and the core ([42dc30a](https://github.com/AvdienkoSergey/modelpact-workbench/commit/42dc30a37820e3d6a9d0946df803a92eddc13ff7))

## [1.10.1](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.10.0...v1.10.1) (2026-12-15)


### Bug Fixes

* **chat:** /review checks book cites even when the background review already judged the answer ([5494158](https://github.com/AvdienkoSergey/modelpact-workbench/commit/549415824d345dd1fc56ec43c7977aa692e8c154))
* **chat:** /review checks book cites even when the background review already judged the answer ([bb14537](https://github.com/AvdienkoSergey/modelpact-workbench/commit/bb1453795251ba32a280a60a88460577d354df8e))

## [1.10.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.9.0...v1.10.0) (2026-12-15)


### Features

* **chat:** /review checks the answer's book cites page by page, and an empty library search tells the model to cite nothing ([c217852](https://github.com/AvdienkoSergey/modelpact-workbench/commit/c217852781afeaacacaaaca1f371e3a06b07f199))
* **chat:** /review checks the answer's book cites page by page, and an empty library search tells the model to cite nothing ([2b7f35b](https://github.com/AvdienkoSergey/modelpact-workbench/commit/2b7f35b44b72326481ab46a34ffec4d453058482))

## [1.9.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.8.1...v1.9.0) (2026-12-15)


### Features

* **bench:** wb bench measures the chat harness and the Ollama cache ([d117de4](https://github.com/AvdienkoSergey/modelpact-workbench/commit/d117de4defe68a8ab398c513733009f0a4bf641c))
* **bench:** wb bench measures the chat on the subject's reference tasks and whether a side request costs the Ollama cache ([f0db110](https://github.com/AvdienkoSergey/modelpact-workbench/commit/f0db1109e5a896c2296335d7ef206f3781b07421))
* core of the workbench as its own package ([714557f](https://github.com/AvdienkoSergey/modelpact-workbench/commit/714557f94e9a79b82f62751031a915705cbe552a))
* **notes:** /open prints the notes before waiting for a question ([f528958](https://github.com/AvdienkoSergey/modelpact-workbench/commit/f528958971f3add67e77e5d2d6ed1ff6292109d8))
* **notes:** /open prints the notes before waiting for a question ([574bcec](https://github.com/AvdienkoSergey/modelpact-workbench/commit/574bcec0d62a8098ac9a3c1e3af87c009453a52d))
* **notes:** /squeeze keeps my questions and only cited pages by code ([9996649](https://github.com/AvdienkoSergey/modelpact-workbench/commit/9996649be13983004b9c850746df4c1152e3368d))
* **notes:** /squeeze keeps my questions and only cited pages by code ([5bed4e1](https://github.com/AvdienkoSergey/modelpact-workbench/commit/5bed4e1fb774ac4a75a07d100e96bdfbd7e39756))
* **notes:** /squeeze shows the summary and asks to roll it back ([6f071c0](https://github.com/AvdienkoSergey/modelpact-workbench/commit/6f071c028ef1603a630d0405791248c363339636))
* **notes:** /squeeze shows the summary and asks to roll it back ([19130d8](https://github.com/AvdienkoSergey/modelpact-workbench/commit/19130d810365f79381bbb5f4496b0770090c9b78))
* **rules:** one rules file for the model, and wb bench judges the cache by reading time ([71778bd](https://github.com/AvdienkoSergey/modelpact-workbench/commit/71778bdbfa711a1cfde043a228f5098795d1358c))
* **rules:** one rules file for the model: instruction rules always, turn rules only when the question has their words, /rules shows them ([3084a86](https://github.com/AvdienkoSergey/modelpact-workbench/commit/3084a861ffa552a90229ede6e2a05194576fa535))
* **squeeze:** check each summary citation against its library page, match cited pages by book and drop LaTeX arrows ([a171752](https://github.com/AvdienkoSergey/modelpact-workbench/commit/a171752df4ac51104206313efa5144605faf2447))
* **squeeze:** check summary citations against library pages, match cited pages by book, drop LaTeX arrows ([b3262bf](https://github.com/AvdienkoSergey/modelpact-workbench/commit/b3262bf98733ef35e1216e64d79907280d004f97))
* **squeeze:** fix unconfirmed citations from the whole library or drop them; sources follow the final citations ([a4b36f5](https://github.com/AvdienkoSergey/modelpact-workbench/commit/a4b36f58f09a4d907e02cf041815dc7c76d3cd9c))
* **squeeze:** replace an unconfirmed citation with a page the model confirms anywhere in the library, or drop it, and list sources from the final citations ([a80c6b6](https://github.com/AvdienkoSergey/modelpact-workbench/commit/a80c6b6e55b45e0475b096d4042232ee774d4396))
* **squeeze:** squeeze each turn on its own and append it to the previous summary ([d3b4240](https://github.com/AvdienkoSergey/modelpact-workbench/commit/d3b4240319d4be2c87c05b2f8f77f7f09030e172))
* **squeeze:** squeeze each turn on its own and append it to the previous summary instead of retelling it ([3d2c221](https://github.com/AvdienkoSergey/modelpact-workbench/commit/3d2c2212e7cd9c17a0c3a8edb153c3156f1d7054))


### Bug Fixes

* **bench:** judge the Ollama cache by reading time, report medians and keep the text of a wrong answer ([c266121](https://github.com/AvdienkoSergey/modelpact-workbench/commit/c2661214fd5d03e891beb28a7af56283c295c141))
* **library:** HTML text is unescaped once and scripts are always dropped ([0e0b48d](https://github.com/AvdienkoSergey/modelpact-workbench/commit/0e0b48d57f24b1210464b402fb4c8791fc9c286d))
* **library:** HTML text is unescaped once and scripts are always dropped ([0ef9507](https://github.com/AvdienkoSergey/modelpact-workbench/commit/0ef95070cc6d7e46d30b218dcaa7d05f688bf05f))
* **model-check:** read LaTeX formulas in an answer as plain text before checking it ([cf13f39](https://github.com/AvdienkoSergey/modelpact-workbench/commit/cf13f39c04c820d88db9d268b59a09966ab22283))
* **model-check:** read LaTeX formulas in an answer as plain text before checking it ([413626b](https://github.com/AvdienkoSergey/modelpact-workbench/commit/413626bd45f58ec856162d108f6245266822f790))
* **squeeze:** the model no longer echoes the old summary title or lists found-only pages ([1e12a07](https://github.com/AvdienkoSergey/modelpact-workbench/commit/1e12a07c0d67df3aaa8c37a059a8e773b7ddc5f8))
* **squeeze:** the model no longer echoes the old summary title or lists found-only pages ([b541e20](https://github.com/AvdienkoSergey/modelpact-workbench/commit/b541e20f712299bf6a0c6f14cee66cb1c909d9c6))


### Refactoring

* **notes:** good-code pass over /open printing ([55d07a8](https://github.com/AvdienkoSergey/modelpact-workbench/commit/55d07a88f05148be847ef43863f5985cb5cf42fc))
* **notes:** good-code pass over /open printing ([1a72618](https://github.com/AvdienkoSergey/modelpact-workbench/commit/1a726188d6d6d51f5634772fd100dc8723f1a8aa))


### Documentation

* badges and a Russian README, like modelpact ([77ee1c5](https://github.com/AvdienkoSergey/modelpact-workbench/commit/77ee1c5f19ef15d7b873da92b9b3a4f41b688825))
* security policy, contributing guide, code of conduct and templates ([52f2127](https://github.com/AvdienkoSergey/modelpact-workbench/commit/52f21279a3c8f8a3abf7e22a24307ae3d59a4de8))


### Build System

* **deps-dev:** bump @types/node ([b3fdcef](https://github.com/AvdienkoSergey/modelpact-workbench/commit/b3fdcef78bc3ddf269c8e648b6e9e6091ee56474))
* **deps-dev:** bump @types/node from 26.6.11 to 26.6.12 in the dev-dependencies group across 1 directory ([bf70a6a](https://github.com/AvdienkoSergey/modelpact-workbench/commit/bf70a6a863756aa0a4aadb023d68d1524165d76c))
* **deps:** bump the dependencies group across 1 directory with 2 updates ([f3186b9](https://github.com/AvdienkoSergey/modelpact-workbench/commit/f3186b9d184caee0acaa9bb0e622f81131ec9f67))
* **deps:** bump the dependencies group across 1 directory with 2 updates ([ffa7de5](https://github.com/AvdienkoSergey/modelpact-workbench/commit/ffa7de5f1231f42c7907fe9e0f0212367ce62c9b))
* lint with eslint, like the sibling packages ([9fc588d](https://github.com/AvdienkoSergey/modelpact-workbench/commit/9fc588d7b0d261d26032c954aa8eef233835070c))


### CI

* lint, format check and CodeQL, like the sibling packages ([02cbd75](https://github.com/AvdienkoSergey/modelpact-workbench/commit/02cbd752823ed304ed2ab5f6355b1261d4d3a295))
* run on pull requests only, like the sibling packages ([33db98f](https://github.com/AvdienkoSergey/modelpact-workbench/commit/33db98f20e336a06417397e78e88083af283ce7f))

## [1.8.1](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.8.0...v1.8.1) (2026-12-15)


### Bug Fixes

* **model-check:** read LaTeX formulas in an answer as plain text before checking it ([cf13f39](https://github.com/AvdienkoSergey/modelpact-workbench/commit/cf13f39c04c820d88db9d268b59a09966ab22283))
* **model-check:** read LaTeX formulas in an answer as plain text before checking it ([413626b](https://github.com/AvdienkoSergey/modelpact-workbench/commit/413626bd45f58ec856162d108f6245266822f790))

## [1.8.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.7.0...v1.8.0) (2026-12-15)


### Features

* **rules:** one rules file for the model, and wb bench judges the cache by reading time ([71778bd](https://github.com/AvdienkoSergey/modelpact-workbench/commit/71778bdbfa711a1cfde043a228f5098795d1358c))
* **rules:** one rules file for the model: instruction rules always, turn rules only when the question has their words, /rules shows them ([3084a86](https://github.com/AvdienkoSergey/modelpact-workbench/commit/3084a861ffa552a90229ede6e2a05194576fa535))


### Bug Fixes

* **bench:** judge the Ollama cache by reading time, report medians and keep the text of a wrong answer ([c266121](https://github.com/AvdienkoSergey/modelpact-workbench/commit/c2661214fd5d03e891beb28a7af56283c295c141))

## [1.7.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.6.0...v1.7.0) (2026-12-15)


### Features

* **bench:** wb bench measures the chat harness and the Ollama cache ([d117de4](https://github.com/AvdienkoSergey/modelpact-workbench/commit/d117de4defe68a8ab398c513733009f0a4bf641c))
* **bench:** wb bench measures the chat on the subject's reference tasks and whether a side request costs the Ollama cache ([f0db110](https://github.com/AvdienkoSergey/modelpact-workbench/commit/f0db1109e5a896c2296335d7ef206f3781b07421))

## [1.6.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.5.0...v1.6.0) (2026-12-15)


### Features

* **squeeze:** fix unconfirmed citations from the whole library or drop them; sources follow the final citations ([a4b36f5](https://github.com/AvdienkoSergey/modelpact-workbench/commit/a4b36f58f09a4d907e02cf041815dc7c76d3cd9c))
* **squeeze:** replace an unconfirmed citation with a page the model confirms anywhere in the library, or drop it, and list sources from the final citations ([a80c6b6](https://github.com/AvdienkoSergey/modelpact-workbench/commit/a80c6b6e55b45e0475b096d4042232ee774d4396))

## [1.5.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.4.0...v1.5.0) (2026-12-15)


### Features

* **squeeze:** check each summary citation against its library page, match cited pages by book and drop LaTeX arrows ([a171752](https://github.com/AvdienkoSergey/modelpact-workbench/commit/a171752df4ac51104206313efa5144605faf2447))
* **squeeze:** check summary citations against library pages, match cited pages by book, drop LaTeX arrows ([b3262bf](https://github.com/AvdienkoSergey/modelpact-workbench/commit/b3262bf98733ef35e1216e64d79907280d004f97))

## [1.4.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.3.2...v1.4.0) (2026-12-15)


### Features

* **squeeze:** squeeze each turn on its own and append it to the previous summary ([d3b4240](https://github.com/AvdienkoSergey/modelpact-workbench/commit/d3b4240319d4be2c87c05b2f8f77f7f09030e172))
* **squeeze:** squeeze each turn on its own and append it to the previous summary instead of retelling it ([3d2c221](https://github.com/AvdienkoSergey/modelpact-workbench/commit/3d2c2212e7cd9c17a0c3a8edb153c3156f1d7054))

## [1.3.2](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.3.1...v1.3.2) (2026-12-15)


### Bug Fixes

* **squeeze:** the model no longer echoes the old summary title or lists found-only pages ([1e12a07](https://github.com/AvdienkoSergey/modelpact-workbench/commit/1e12a07c0d67df3aaa8c37a059a8e773b7ddc5f8))
* **squeeze:** the model no longer echoes the old summary title or lists found-only pages ([b541e20](https://github.com/AvdienkoSergey/modelpact-workbench/commit/b541e20f712299bf6a0c6f14cee66cb1c909d9c6))

## [1.3.1](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.3.0...v1.3.1) (2026-12-15)


### Bug Fixes

* **library:** HTML text is unescaped once and scripts are always dropped ([0e0b48d](https://github.com/AvdienkoSergey/modelpact-workbench/commit/0e0b48d57f24b1210464b402fb4c8791fc9c286d))
* **library:** HTML text is unescaped once and scripts are always dropped ([0ef9507](https://github.com/AvdienkoSergey/modelpact-workbench/commit/0ef95070cc6d7e46d30b218dcaa7d05f688bf05f))

## [1.3.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.2.0...v1.3.0) (2026-12-15)


### Features

* **notes:** /open prints the notes before waiting for a question ([f528958](https://github.com/AvdienkoSergey/modelpact-workbench/commit/f528958971f3add67e77e5d2d6ed1ff6292109d8))
* **notes:** /open prints the notes before waiting for a question ([574bcec](https://github.com/AvdienkoSergey/modelpact-workbench/commit/574bcec0d62a8098ac9a3c1e3af87c009453a52d))


### Refactoring

* **notes:** good-code pass over /open printing ([55d07a8](https://github.com/AvdienkoSergey/modelpact-workbench/commit/55d07a88f05148be847ef43863f5985cb5cf42fc))
* **notes:** good-code pass over /open printing ([1a72618](https://github.com/AvdienkoSergey/modelpact-workbench/commit/1a726188d6d6d51f5634772fd100dc8723f1a8aa))

## [1.2.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.1.0...v1.2.0) (2026-12-15)


### Features

* **notes:** /squeeze keeps my questions and only cited pages by code ([9996649](https://github.com/AvdienkoSergey/modelpact-workbench/commit/9996649be13983004b9c850746df4c1152e3368d))
* **notes:** /squeeze keeps my questions and only cited pages by code ([5bed4e1](https://github.com/AvdienkoSergey/modelpact-workbench/commit/5bed4e1fb774ac4a75a07d100e96bdfbd7e39756))

## [1.1.0](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.0.2...v1.1.0) (2026-12-15)


### Features

* **notes:** /squeeze shows the summary and asks to roll it back ([6f071c0](https://github.com/AvdienkoSergey/modelpact-workbench/commit/6f071c028ef1603a630d0405791248c363339636))
* **notes:** /squeeze shows the summary and asks to roll it back ([19130d8](https://github.com/AvdienkoSergey/modelpact-workbench/commit/19130d810365f79381bbb5f4496b0770090c9b78))

## [1.0.2](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.0.1...v1.0.2) (2026-12-14)


### Documentation

* badges and a Russian README, like modelpact ([77ee1c5](https://github.com/AvdienkoSergey/modelpact-workbench/commit/77ee1c5f19ef15d7b873da92b9b3a4f41b688825))
* security policy, contributing guide, code of conduct and templates ([52f2127](https://github.com/AvdienkoSergey/modelpact-workbench/commit/52f21279a3c8f8a3abf7e22a24307ae3d59a4de8))


### Build System

* lint with eslint, like the sibling packages ([9fc588d](https://github.com/AvdienkoSergey/modelpact-workbench/commit/9fc588d7b0d261d26032c954aa8eef233835070c))


### CI

* lint, format check and CodeQL, like the sibling packages ([02cbd75](https://github.com/AvdienkoSergey/modelpact-workbench/commit/02cbd752823ed304ed2ab5f6355b1261d4d3a295))

## [1.0.1](https://github.com/AvdienkoSergey/modelpact-workbench/compare/v1.0.0...v1.0.1) (2026-12-14)


### Build System

* **deps-dev:** bump @types/node ([b3fdcef](https://github.com/AvdienkoSergey/modelpact-workbench/commit/b3fdcef78bc3ddf269c8e648b6e9e6091ee56474))
* **deps-dev:** bump @types/node from 26.6.11 to 26.6.12 in the dev-dependencies group across 1 directory ([bf70a6a](https://github.com/AvdienkoSergey/modelpact-workbench/commit/bf70a6a863756aa0a4aadb023d68d1524165d76c))
* **deps:** bump the dependencies group across 1 directory with 2 updates ([f3186b9](https://github.com/AvdienkoSergey/modelpact-workbench/commit/f3186b9d184caee0acaa9bb0e622f81131ec9f67))
* **deps:** bump the dependencies group across 1 directory with 2 updates ([ffa7de5](https://github.com/AvdienkoSergey/modelpact-workbench/commit/ffa7de5f1231f42c7907fe9e0f0212367ce62c9b))

## 1.0.0 (2026-12-14)


### Features

* core of the workbench as its own package ([714557f](https://github.com/AvdienkoSergey/modelpact-workbench/commit/714557f94e9a79b82f62751031a915705cbe552a))


### CI

* run on pull requests only, like the sibling packages ([33db98f](https://github.com/AvdienkoSergey/modelpact-workbench/commit/33db98f20e336a06417397e78e88083af283ce7f))
