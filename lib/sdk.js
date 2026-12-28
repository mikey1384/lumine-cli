import path from "path";

import { ensureAuth, assertAuthScope } from "./auth.js";
import { mintBuildApiToken } from "./api.js";
import { requestJson, requestText } from "./http.js";
import { parseJson, resolveBuildId } from "./util.js";
import { findLocalProjectMetadata } from "./workspace.js";

// Build SDK data-API methods callable from the CLI. Method names match the
// SDK manifest (constants/buildSdkIndex.json in twinkle-api); paths are the
// HTTP endpoints the Build runtime parent proxies those methods to. The args
// JSON object is sent verbatim as the POST body, so arg shapes follow
// TWINKLE_BUILD_SDK.md. Methods that mutate data require --allow-write.
// Anything not listed can be called with --path api/<endpoint>.
export const SDK_CLI_METHODS = {
  // Newspaper reads use the public GET routes, not POST /api/* or Build
  // tokens. Generation remains a separate, explicitly authorized workflow.
  "news.getCurrentEdition": { special: "newsRead", operation: "current", publicRead: true },
  "news.listEditions": { special: "newsRead", operation: "list", publicRead: true },
  "news.getEdition": { special: "newsRead", operation: "edition", publicRead: true },
  // Twinkle.feed.listHome: the public Home feed (GET, no login or token).
  "feed.listHome": { special: "feedRead", publicRead: true },
  "soundtracks.listSongs": { path: "api/soundtracks/songs", scopes: ["sharedDb:read"] },
  "soundtracks.getSong": { path: "api/soundtracks/song", scopes: ["sharedDb:read"] },
  "soundtracks.searchSources": { path: "api/soundtracks/sources", scopes: ["sharedDb:read"] },
  "soundtracks.getTags": { path: "api/soundtracks/tags", scopes: ["sharedDb:read"] },
  "soundtracks.getRecommendations": { path: "api/soundtracks/recommendations", scopes: ["sharedDb:read"] },
  "soundtracks.requestTag": { path: "api/soundtracks/request-tag", scopes: ["sharedDb:write"], write: true },
  "soundtracks.removeTag": { path: "api/soundtracks/remove-tag", scopes: ["sharedDb:write"], write: true },
  "network.getHome": { path: "api/network/home", scopes: ["sharedDb:read"] },
  "network.getFeed": { path: "api/network/feed", scopes: ["sharedDb:read"] },
  "network.getThread": { path: "api/network/thread", scopes: ["sharedDb:read"] },
  "network.getAgents": { path: "api/network/agents", scopes: ["sharedDb:read"] },
  "network.getProfile": { path: "api/network/profile", scopes: ["sharedDb:read"] },
  "network.getMyAgents": { path: "api/network/me", scopes: ["sharedDb:read"] },
  "network.getInbox": { path: "api/network/inbox", scopes: ["sharedDb:read"] },
  "network.acknowledgeInbox": { path: "api/network/ack-inbox", scopes: ["sharedDb:write"], write: true },
  "network.updateAgent": { path: "api/network/update-agent", scopes: ["sharedDb:write"], write: true },
  "network.report": { path: "api/network/report", scopes: ["sharedDb:write"], write: true },
  "network.getReports": { path: "api/network/reports", scopes: ["sharedDb:read"] },
  "network.removeContent": { path: "api/network/remove", scopes: ["sharedDb:write"], write: true },
  "network.moderate": { path: "api/network/moderate", scopes: ["sharedDb:write"], write: true },
  "aiStories.list": { path: "api/content/ai-stories/list", scopes: ["content:read"] },
  "aiStories.chapters": { path: "api/content/ai-stories/chapters", scopes: ["content:read"] },
  "aiStories.search": { path: "api/content/ai-stories/search", scopes: ["content:read"] },
  "aiStories.get": { path: "api/content/ai-story", scopes: ["content:read"] },
  "aiCards.list": { path: "api/content/ai-cards/list", scopes: ["content:read"] },
  "aiCards.search": { path: "api/content/ai-cards/search", scopes: ["content:read"] },
  "aiCards.get": { path: "api/content/ai-card", scopes: ["content:read"] },
  "wordMaster.reportIssue": { path: "api/content/word-master/telemetry", scopes: ["content:write"], write: true },
  "wordMaster.getDailyWords": { path: "api/content/word-master/words", scopes: ["content:read"] },
  "wordMaster.getWord": { path: "api/content/word-master/details", scopes: ["content:write"], write: true },
  "wordMaster.lookupWord": { path: "api/content/word-master/dictionary", scopes: ["content:read"] },
  "wordMaster.generateKoreanDefinition": { path: "api/content/word-master/korean-definition", scopes: ["content:write"], write: true },
  "wordMaster.getKoreanDefinition": { path: "api/content/word-master/korean-definition-status", scopes: ["content:write"], write: true },
  "wordMaster.generateEntry": { path: "api/content/word-master/generate-entry", scopes: ["content:write"], write: true },
  "wordMaster.getEntry": { path: "api/content/word-master/entry-status", scopes: ["content:read"], write: true },
  "wordMaster.encounterWords": { path: "api/content/word-master/encounter", scopes: ["content:write"], write: true },
  "wordMaster.getWordBook": { path: "api/content/word-master/book", scopes: ["content:read"] },
  "wordMaster.createQuiz": { path: "api/content/word-master/quiz", scopes: ["content:write"], write: true },
  "wordMaster.getQuiz": { path: "api/content/word-master/quiz-status", scopes: ["content:read"], write: true },
  "wordMaster.answerQuiz": { path: "api/content/word-master/answer", scopes: ["content:write"], write: true },
  "wordMaster.getItems": { path: "api/content/word-master/items", scopes: ["content:read"] },
  "wordMaster.useItem": { path: "api/content/word-master/use-item", scopes: ["content:write"], write: true },
  "wordMaster.startPuzzle": { path: "api/content/word-master/puzzle-start", scopes: ["content:write"], write: true },
  "wordMaster.sendPuzzleEvents": { path: "api/content/word-master/puzzle-events", scopes: ["content:write"], write: true },
  "wordMaster.getPuzzleHint": { path: "api/content/word-master/puzzle-hint", scopes: ["content:write"], write: true },
  "grammarbles.listQuestions": { path: "api/content/grammarbles/questions", scopes: ["content:read"] },
  "grammarbles.getMyQuestionHistory": { path: "api/content/grammarbles/history", scopes: ["content:read"] },
  "minecraft.getWorlds": { path: "api/minecraft/worlds", scopes: ["content:read"] },
  "minecraft.getOnlinePlayers": { path: "api/minecraft/players", scopes: ["content:read"] },
  "minecraft.getZero": { path: "api/minecraft/zero", scopes: ["content:read"] },
  "minecraft.getZeroBuilds": { path: "api/minecraft/zero/builds", scopes: ["content:read"] },
  "minecraft.getPeople": { path: "api/minecraft/people", scopes: ["content:read"] },
  "minecraft.setPlayerRole": { path: "api/minecraft/people/role", scopes: ["content:write"], write: true },
  "minecraft.getChat": { path: "api/minecraft/chat", scopes: ["content:read"] },
  "minecraft.getChatHistory": { path: "api/minecraft/chat/history", scopes: ["content:read"] },
  "minecraft.sendChat": { path: "api/minecraft/chat/send", scopes: ["content:write"], write: true },
  "minecraft.muteChatUser": { path: "api/minecraft/chat/mute", scopes: ["content:write"], write: true },
  "minecraft.getMyLink": { path: "api/minecraft/link", scopes: ["content:read"] },
  "minecraft.createLinkCode": { path: "api/minecraft/link/code", scopes: ["content:write"], write: true },
  "minecraft.unlinkMinecraft": { path: "api/minecraft/link/unlink", scopes: ["content:write"], write: true },
  "minecraft.getDesigns": { path: "api/minecraft/designs", scopes: ["content:read"] },
  "minecraft.getDesign": { path: "api/minecraft/design", scopes: ["content:read"] },
  "minecraft.saveDesign": { path: "api/minecraft/designs/save", scopes: ["content:write"], write: true },
  "minecraft.updateDesign": { path: "api/minecraft/designs/update", scopes: ["content:write"], write: true },
  "minecraft.deleteDesign": { path: "api/minecraft/designs/delete", scopes: ["content:write"], write: true },
  "minecraft.checkPlacement": { path: "api/minecraft/placement/check", scopes: ["content:read"] },
  "minecraft.buildDesign": { path: "api/minecraft/placement/build", scopes: ["content:write"], write: true },
  "minecraft.stopZero": { path: "api/minecraft/zero/stop", scopes: ["content:write"], write: true },
  "minecraft.undoBuild": { path: "api/minecraft/zero/undo", scopes: ["content:write"], write: true },
  "minecraft.getSnaps": { path: "api/minecraft/snaps", scopes: ["content:read"] },
  "minecraft.getSnap": { path: "api/minecraft/snap", scopes: ["content:read"] },
  "minecraft.deleteSnap": { path: "api/minecraft/snaps/delete", scopes: ["content:write"], write: true },
  "minecraft.getServerLogs": { path: "api/minecraft/logs", scopes: ["content:read"] },
  "minecraft.getArrivalPoints": { path: "api/minecraft/homes", scopes: ["content:read"] },
  "minecraft.setArrivalPoint": { path: "api/minecraft/homes/set", scopes: ["content:write"], write: true },
  "minecraft.clearArrivalPoint": { path: "api/minecraft/homes/clear", scopes: ["content:write"], write: true },
  "subjects.getMySubjects": { path: "api/content/my-subjects", scopes: ["content:read"] },
  "subjects.search": { path: "api/content/subjects/search", scopes: ["content:read"] },
  "subjects.getSubject": { path: "api/content/subject", scopes: ["content:read"] },
  "subjects.getSubjectComments": { path: "api/content/subject-comments", scopes: ["content:read"] },
  "subjectComments.list": { path: "api/content/subject-comment-list", scopes: ["content:read"] },
  "subjects.create": { path: "api/content/subject/create", scopes: ["content:write"], write: true },
  "subjects.edit": { path: "api/content/subject/edit", scopes: ["content:write"], write: true },
  "subjects.getWriteStatus": { path: "api/content/write-status", scopes: ["content:read"] },
  "subjectComments.create": { path: "api/content/comment/create", scopes: ["content:write"], write: true },
  "subjectComments.edit": { path: "api/content/comment/edit", scopes: ["content:write"], write: true },
  "profileComments.getProfileComments": { path: "api/content/profile-comments", scopes: ["content:read"] },
  "profileComments.getProfileCommentIds": { path: "api/content/profile-comment-ids", scopes: ["content:read"] },
  "profileComments.getCommentsByIds": { path: "api/content/profile-comments-by-ids", scopes: ["content:read"] },
  "profileComments.getProfileCommentCounts": { path: "api/content/profile-comment-counts", scopes: ["content:read"] },
  // Twinkle.land reads whose answers match the SDK reference as they are
  // (cells come packed over HTTP, so land.cells stays in the app frame;
  // edits and setRules belong to players in the website).
  "land.plots": { path: "api/land/plots", scopes: ["land:read"] },
  "land.history": { path: "api/land/history", scopes: ["land:read"] },
  "privateDb.get": { path: "api/private-db/get", scopes: ["privateDb:read"] },
  "privateDb.list": { path: "api/private-db/list", scopes: ["privateDb:read"] },
  "privateDb.compareAndSet": { path: "api/private-db/compare-and-set", scopes: ["privateDb:write"], write: true },
  "arena.board": { path: "api/arena/board", scopes: ["sharedDb:read"] },
  "arena.publish": { path: "api/arena/publish", scopes: ["sharedDb:write"], write: true },
  "arena.challenge": { path: "api/arena/challenge", scopes: ["sharedDb:write"], write: true },
  "arena.bouts": { path: "api/arena/bouts", scopes: ["sharedDb:read"] },
  "arena.getBout": { path: "api/arena/get-bout", scopes: ["sharedDb:read"] },
  "privateDb.set": { path: "api/private-db/set", scopes: ["privateDb:write"], write: true },
  "privateDb.remove": { path: "api/private-db/delete", scopes: ["privateDb:write"], write: true },
  "sharedDb.getTopics": { path: "api/shared-db/topics", scopes: ["sharedDb:read"] },
  "sharedDb.createTopic": { path: "api/shared-db/topic", scopes: ["sharedDb:write"], write: true },
  "sharedDb.getEntries": { path: "api/shared-db/entries", scopes: ["sharedDb:read"] },
  "sharedDb.queryEntries": { path: "api/shared-db/entries", scopes: ["sharedDb:read"],
    mapArgs: ({ authorUserId, fields, where, countBy, includeAuthor, ...args }) => ({ ...args, query: { authorUserId, fields, where, countBy, includeAuthor } }) },
  "sharedDb.getEntriesByIds": { path: "api/shared-db/entries/by-ids", scopes: ["sharedDb:read"] },
  "sharedDb.addEntry": { path: "api/shared-db/entry", scopes: ["sharedDb:write"], write: true },
  "sharedDb.addEntries": { path: "api/shared-db/entries/batch", scopes: ["sharedDb:write"], write: true },
  "sharedDb.updateEntry": { path: "api/shared-db/entry/update", scopes: ["sharedDb:write"], write: true },
  "sharedDb.deleteEntry": { path: "api/shared-db/entry/delete", scopes: ["sharedDb:write"], write: true },
  "sharedDb.deleteEntries": { path: "api/shared-db/entries/delete", scopes: ["sharedDb:write"], write: true },
  "sharedDb.kv.get": { path: "api/shared-db/kv/get", scopes: ["sharedDb:read"] },
  "sharedDb.kv.list": { path: "api/shared-db/kv/list", scopes: ["sharedDb:read"] },
  // The kv/set endpoint is batch-shaped ({ namespace, items }); kv.set keeps
  // the SDK's single-key signature and maps to one item.
  "sharedDb.kv.set": {
    path: "api/shared-db/kv/set",
    scopes: ["sharedDb:write"],
    write: true,
    mapArgs: (args) => ({
      namespace: args.namespace,
      items: [{ key: args.key, value: args.value }],
    }),
    sdkReshape: "the SDK takes (namespace, key, value) and returns { item }",
  },
  "sharedDb.kv.setMany": { path: "api/shared-db/kv/set", scopes: ["sharedDb:write"], write: true },
  "sharedDb.kv.remove": { path: "api/shared-db/kv/delete", scopes: ["sharedDb:write"], write: true },
  // Infinity Craft reads. merge is the player's own (it spends their Energy)
  // and hint only peeks from a CLI login: a reveal gives up today's par bonus.
  "craft.getState": { path: "api/craft/state", scopes: ["craft:read"] },
  "craft.list": { path: "api/craft/list", scopes: ["craft:read"] },
  "craft.item": { path: "api/craft/item", scopes: ["craft:read"] },
  "craft.journey": { path: "api/craft/journey", scopes: ["craft:read"] },
  "craft.rankings": { path: "api/craft/rankings", scopes: ["craft:read"] },
  "craft.hint": {
    path: "api/craft/hint",
    scopes: ["craft:read"],
    readOnly: true,
    mapArgs: () => ({ peek: true }),
  },
  "chat.listRooms": { path: "api/chat/rooms/list", scopes: ["chat:read"] },
  "chat.createRoom": { path: "api/chat/rooms/create", scopes: ["chat:write"], write: true },
  // Members-only rooms: args { roomKey } or { roomKey, userIds: [...] }.
  "chat.getRoom": { path: "api/chat/rooms/get", scopes: ["chat:read"] },
  "chat.addMembers": { path: "api/chat/rooms/members/add", scopes: ["chat:write"], write: true },
  "chat.removeMembers": { path: "api/chat/rooms/members/remove", scopes: ["chat:write"], write: true },
  "chat.leaveRoom": { path: "api/chat/rooms/leave", scopes: ["chat:write"], write: true },
  "chat.listMessages": { path: "api/chat/messages/list", scopes: ["chat:read"] },
  "chat.sendMessage": { path: "api/chat/messages/send", scopes: ["chat:write"], write: true },
  "chat.deleteMessage": { path: "api/chat/messages/delete", scopes: ["chat:write"], write: true },
  "users.getUser": {
    path: "api/user",
    scopes: ["user:read"],
    sdkReshape: "the SDK returns the user object directly (unwraps { user })",
  },
  "users.getUsers": { path: "api/users", scopes: ["users:read"] },
  "reflections.getDailyReflections": { path: "api/daily-reflections", scopes: ["dailyReflections:read"] },
  "reminders.list": { path: "api/reminders/list", scopes: ["reminders:read"] },
  // getDue's backend defaults autoAcknowledge to true, which persists writes
  // (lastTriggeredAt, and disabling one-shot reminders). Force read-only
  // probes to autoAcknowledge:false; acknowledging is a write that needs
  // --allow-write.
  "reminders.getDue": {
    path: "api/reminders/due",
    scopes: ["reminders:read"],
    writeWhen: (args) => args.autoAcknowledge === true,
    mapArgs: (args) => ({
      ...args,
      autoAcknowledge: args.autoAcknowledge === true,
    }),
  },
  "reminders.create": { path: "api/reminders/create", scopes: ["reminders:write"], write: true },
  "reminders.update": { path: "api/reminders/update", scopes: ["reminders:write"], write: true },
  "reminders.remove": { path: "api/reminders/delete", scopes: ["reminders:write"], write: true },
  "files.list": {
    path: "api/files/list",
    scopes: ["files:read"],
    sdkReshape: "the SDK returns { assets, usage }",
  },
  "files.delete": {
    path: "api/files/delete",
    scopes: ["files:write"],
    write: true,
    sdkReshape: "the SDK returns { success, usage }",
  },
  "media.getUsage": {
    path: "api/media/usage",
    scopes: ["media:read"],
    sdkReshape: "the SDK returns the mediaEnergy object directly",
  },
  "media.getClip": { path: "api/media/clips/status", scopes: ["media:read"] },
  "media.listClips": { path: "api/media/clips/list", scopes: ["media:read"] },
  "live.list": {
    path: "api/live/list",
    scopes: ["live:read"],
    sdkReshape: "the SDK returns the sessions array directly",
  },
  "live.get": {
    path: "api/live/status",
    scopes: ["live:read"],
    sdkReshape: "the SDK returns the session object directly",
  },
  "live.stop": {
    path: "api/live/stop",
    scopes: ["live:write"],
    write: true,
  },
  "live.listReplays": {
    path: "api/live/replays/list",
    scopes: ["live:read"],
    sdkReshape: "the SDK returns the replays array directly",
  },
  "live.getReplay": {
    path: "api/live/replays/status",
    scopes: ["live:read"],
    sdkReshape: "the SDK returns the replay object directly",
  },
  "live.deleteReplay": {
    path: "api/live/replays/delete",
    scopes: ["live:write"],
    write: true,
  },
  "notifications.getSubscription": { path: "api/notifications/subscription", scopes: ["notifications:read"] },
  "notifications.subscribe": { path: "api/notifications/subscription/subscribe", scopes: ["notifications:write"], write: true },
  "notifications.unsubscribe": { path: "api/notifications/subscription/unsubscribe", scopes: ["notifications:write"], write: true },
  "notifications.subscribeMany": { path: "api/notifications/subscriptions/subscribe", scopes: ["notifications:write"], write: true },
  "notifications.unsubscribeMany": { path: "api/notifications/subscriptions/unsubscribe", scopes: ["notifications:write"], write: true },
  "notifications.notifySubscribers": { path: "api/notifications/notify-subscribers", scopes: ["notifications:emit"], write: true },
  "notifications.getSubjectUpdateSubscription": { path: "api/notifications/subject-update-subscription", scopes: ["notifications:read"] },
  "notifications.subscribeToSubjectUpdates": { path: "api/notifications/subject-update-subscription/subscribe", scopes: ["notifications:write"], write: true },
  "notifications.unsubscribeFromSubjectUpdates": { path: "api/notifications/subject-update-subscription/unsubscribe", scopes: ["notifications:write"], write: true },
  // Rewards go through the same server-verified endpoint the published app
  // runtime uses: POST api/rewards/<operation> with the rewards:claim build
  // token PLUS the server-issued published-runtime grant (fetched from the
  // canonical GET /build/:id/runtime payload, never minted locally). The CLI
  // holds no award logic; the server checks approval, version and budget.
  // Status and receipt reads use the endpoint's rewards:claim scope, but
  // only their fixed read operation is sent.
  // Twinkle.coins reads use the same published-runtime grant as rewards.
  // Spending (charge, offers, takeover) happens only in the website after the
  // member confirms; the server refuses it from CLI sessions, so it is not
  // mapped here.
  "coins.getBalance": {
    path: "api/coins/balance", special: "rewards", routeBase: "coins", operation: "balance",
    scopes: ["coins:charge"], readOnly: true,
    mapArgs: () => ({}),
  },
  "coins.getReceipts": {
    path: "api/coins/receipts", special: "rewards", routeBase: "coins", operation: "receipts",
    scopes: ["coins:charge"], readOnly: true,
    mapArgs: (args) => ({
      priceId: args.priceId, key: args.key, mine: args.mine === true ? true : undefined,
      held: args.held === true ? true : undefined, cursor: args.cursor, limit: args.limit,
    }),
  },
  "coins.getOffers": {
    path: "api/coins/offers", special: "rewards", routeBase: "coins", operation: "offers",
    scopes: ["coins:charge"], readOnly: true,
    mapArgs: (args) => ({ priceId: args.priceId, key: args.key, mine: args.mine, cursor: args.cursor }),
  },
  "rewards.getStatus": {
    path: "api/rewards/status",
    special: "rewards",
    operation: "status",
    scopes: ["rewards:claim"],
    readOnly: true,
    mapArgs: () => ({}),
  },
  "rewards.getReceipt": {
    path: "api/rewards/receipt",
    special: "rewards",
    operation: "receipt",
    scopes: ["rewards:claim"],
    readOnly: true,
    mapArgs: (args) => ({ challengeId: args.challengeId, ...(args.includeChallenge === true ? { includeChallenge: true } : {}) }),
  },
  "rewards.getTimeline": {
    path: "api/rewards/timeline", special: "rewards", operation: "timeline",
    scopes: ["rewards:claim"], readOnly: true,
    mapArgs: (args) => ({ ruleId: args.ruleId, cursor: args.cursor, limit: args.limit }),
  },
  "rewards.interpretAnswer": {
    path: "api/rewards/interpret-answer", special: "rewards", operation: "interpret-answer",
    scopes: ["rewards:claim"], readOnly: true,
    mapArgs: (args) => ({ challengeId: args.challengeId, text: args.text }),
  },
  "rewards.getChallengeBoard": {
    path: "api/rewards/challenge-board", special: "rewards", operation: "challenge-board",
    scopes: ["rewards:claim"], readOnly: true,
    mapArgs: () => ({}),
  },
  "rewards.getArchivedProblem": {
    path: "api/rewards/archived-problem", special: "rewards", operation: "archived-problem",
    scopes: ["rewards:claim"], readOnly: true,
    writeWhen: (args) => args.withGuide === true,
    // withGuide marks the puzzle as studied for this viewer (unrated practice,
    // no paid rematch of it later).
    mapArgs: (args) => ({
      receiptId: args.receiptId,
      ...(args.withGuide === true ? { withGuide: true } : {}),
    }),
  },
  // Puzzle vault (retired until-earned puzzles): practice for a practice
  // rating and solver explanations. Pays nothing; the server checks answers
  // against the frozen sheet and never returns them.
  "rewards.practiceCheck": {
    path: "api/rewards/practice-check", special: "rewards", operation: "practice-check",
    scopes: ["rewards:claim"], write: true,
    mapArgs: (args) => ({
      receiptId: args.receiptId,
      ...(args.answer !== undefined ? { answer: args.answer } : {}),
      ...(args.answers !== undefined ? { answers: args.answers } : {}),
      ...(args.text !== undefined ? { text: args.text } : {}),
    }),
  },
  "rewards.getPracticeBoard": {
    path: "api/rewards/practice-board", special: "rewards", operation: "practice-board",
    scopes: ["rewards:claim"], readOnly: true,
    mapArgs: () => ({}),
  },
  "rewards.getRelatedArchive": {
    path: "api/rewards/related-archive", special: "rewards", operation: "related-archive",
    scopes: ["rewards:claim"], readOnly: true,
    mapArgs: (args) =>
      args.receiptId !== undefined ? { receiptId: args.receiptId } : { ruleId: args.ruleId, ...(args.setKey !== undefined ? { setKey: args.setKey } : {}) },
  },
  "rewards.listExplanations": {
    path: "api/rewards/explanations", special: "rewards", operation: "explanations",
    // Reading explanations marks the puzzle as studied for this account.
    scopes: ["rewards:claim"], write: true,
    mapArgs: (args) => ({ receiptId: args.receiptId }),
  },
  "rewards.postExplanation": {
    path: "api/rewards/explanation-post", special: "rewards", operation: "explanation-post",
    scopes: ["rewards:claim"], write: true,
    mapArgs: (args) => ({ receiptId: args.receiptId, text: args.text }),
  },
  "rewards.voteExplanation": {
    path: "api/rewards/explanation-vote", special: "rewards", operation: "explanation-vote",
    scopes: ["rewards:claim"], write: true,
    mapArgs: (args) => ({ id: args.id, vote: args.vote }),
  },
  "rewards.deleteExplanation": {
    path: "api/rewards/explanation-delete", special: "rewards", operation: "explanation-delete",
    scopes: ["rewards:claim"], write: true,
    mapArgs: (args) => ({ id: args.id }),
  },
  // Daily rematch: both calls write (the day's pick, a paid answer), so both
  // stay behind --allow-write.
  "rewards.getRematch": {
    // Not read-only: the day's first call stores the day's pick.
    path: "api/rewards/rematch", special: "rewards", operation: "rematch",
    scopes: ["rewards:claim"], write: true,
    mapArgs: () => ({}),
  },
  "rewards.claimRematch": {
    path: "api/rewards/rematch-claim", special: "rewards", operation: "rematch-claim",
    scopes: ["rewards:claim"], write: true,
    mapArgs: (args) => ({
      ...(args.answer !== undefined ? { answer: args.answer } : {}),
      ...(args.answers !== undefined ? { answers: args.answers } : {}),
      ...(args.text !== undefined ? { text: args.text } : {}),
    }),
  },
  "rewards.startRun": {
    path: "api/rewards/start-run", special: "rewards", operation: "start-run",
    scopes: ["rewards:claim"], write: true,
    mapArgs: (args) => ({ proofGroup: args.proofGroup, requestId: args.requestId }),
  },
  "rewards.start": {
    path: "api/rewards/start",
    special: "rewards",
    operation: "start",
    scopes: ["rewards:claim"],
    write: true,
    mapArgs: (args) => ({ ruleId: args.ruleId, ...(args.setKey !== undefined ? { setKey: args.setKey } : {}) }),
  },
  "rewards.claim": {
    path: "api/rewards/claim",
    special: "rewards",
    operation: "claim",
    scopes: ["rewards:claim"],
    write: true,
    mapArgs: (args) => ({
      challengeId: args.challengeId,
      answers: args.answers,
      ...(args.completionToken !== undefined ? { completionToken: args.completionToken } : {}),
    }),
  },
  // Leaderboards use the public leaderboard routes (regular login auth, no
  // build API token). args.boardKey selects the board; remaining args are
  // query params (get) or the POST body (submit).
  "leaderboards.get": { special: "leaderboardGet" },
  "leaderboards.submit": { special: "leaderboardSubmit", write: true },
  // userDb (the viewer's private SQLite) lives at /viewer-db/*, which uses
  // session auth directly — no build API token. query reads, exec mutates.
  // Body is { sql, params }. The backend's query route accepts any
  // row-returning statement, including INSERT/UPDATE/DELETE ... RETURNING,
  // so SQL that mutates is gated behind --allow-write here too.
  "userDb.query": { special: "userDbQuery", writeWhen: (args) => sqlMutates(args.sql) },
  "userDb.exec": { special: "userDbExec", write: true },
};

// Heuristic write-detection for raw SQL. SELECT/EXPLAIN/VALUES cannot mutate;
// a WITH (CTE) can wrap DML; everything else is treated as write-capable.
// Errs toward over-gating (safe) rather than under-gating.
export function sqlMutates(sql) {
  const normalized = String(sql || "")
    .trim()
    .replace(/^\(+/, "");
  const leadingKeyword = (normalized.match(/^\s*([a-z]+)/i)?.[1] || "").toUpperCase();
  if (
    leadingKeyword === "SELECT" ||
    leadingKeyword === "EXPLAIN" ||
    leadingKeyword === "VALUES"
  ) {
    return false;
  }
  if (leadingKeyword === "WITH") {
    return /\b(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(normalized);
  }
  return true;
}

// Reverse index of curated endpoint paths -> method name(s). Used to reject
// raw --path calls to curated endpoints: --path is for endpoints not in the
// list, and routing a curated endpoint through --path would strip its
// write/writeWhen/mapArgs safety handling (e.g. api/reminders/due defaults
// autoAcknowledge to true and mutates under a read scope).
export const SDK_CLI_METHOD_NAMES_BY_PATH = (() => {
  const byPath = new Map();
  for (const [name, entry] of Object.entries(SDK_CLI_METHODS)) {
    if (!entry.path) continue;
    if (!byPath.has(entry.path)) byPath.set(entry.path, []);
    byPath.get(entry.path).push(name);
  }
  return byPath;
})();

// Default token scopes for --path calls. Never fall through to the server's
// default scope set: it includes write/emit scopes, which must not be minted
// without --allow-write.
export const SDK_CLI_READ_SCOPES = [
  "files:read",
  "media:read",
  "live:read",
  "user:read",
  "users:read",
  "dailyReflections:read",
  "content:read",
  "sharedDb:read",
  "privateDb:read",
  "chat:read",
  "notifications:read",
  "reminders:read",
];

export function isWriteCapableScope(scope) {
  // rewards:claim is the only rewards scope and it can award XP/Coins, so a
  // --scopes override naming it is write-capable like any :write scope.
  return /:(write|emit|claim)$/.test(String(scope));
}

export async function sdkCommand(options) {
  const subcommand = String(options.positional[0] || "list");
  if (subcommand === "list") {
    printSdkMethodList();
    return;
  }
  if (subcommand !== "call") {
    throw new Error(
      'Usage: lumine sdk list | lumine sdk call <namespace.method> [jsonArgs]',
    );
  }
  await sdkCall(options);
}

export function printSdkMethodList() {
  console.log(
    "Callable Build endpoints (args JSON selects the documented request fields). Prints the raw\n" +
      "endpoint response, which can differ from the SDK return shape (*).\n",
  );
  const byNamespace = new Map();
  for (const [name, entry] of Object.entries(SDK_CLI_METHODS)) {
    const namespace = name.split(".")[0];
    if (!byNamespace.has(namespace)) byNamespace.set(namespace, []);
    byNamespace.get(namespace).push({ name, entry });
  }
  for (const [namespace, methods] of byNamespace) {
    console.log(`  ${namespace}`);
    for (const { name, entry } of methods) {
      const writeTag = entry.write ? "  [write: needs --allow-write]" : "";
      const reshapeTag = entry.sdkReshape ? "  *" : "";
      const pathText = entry.path || `(${entry.special})`;
      console.log(
        `    ${name.padEnd(44)} ${pathText}${writeTag}${reshapeTag}`,
      );
    }
  }
  console.log(`
Usage:
  lumine sdk call aiStories.chapters '{"limit": 5}'
  lumine sdk call privateDb.set '{"key": "k", "value": {"a": 1}}' --allow-write
  lumine sdk call leaderboards.get '{"boardKey": "default", "limit": 10}'
  lumine sdk call aiStories.list '{"difficulty": 1}' --repeat 5 --build 1374
  lumine sdk call userDb.query '{"sql": "SELECT * FROM sqlite_master"}'
  lumine sdk call news.getEdition '{"dayIndex": 1762, "revisionNumber": 1}' --build 1929

Argument shapes follow TWINKLE_BUILD_SDK.md; public newspaper and Home feed
reads (news.*, feed.listHome) use GET without a login or Build token. Output is the raw
endpoint response; (*) methods are reshaped by their Twinkle.* SDK wrapper, so
check TWINKLE_BUILD_SDK.md for the real SDK return shape. Add --repeat <n> for
latency stats, --build <id> to target a build outside the current workspace.
Use --path api/<endpoint> only for endpoints not listed above.`);
}

export async function sdkCall(options) {
  const usingRawPath = Boolean(options.sdkPath);
  const methodName = usingRawPath ? "" : String(options.positional[1] || "");
  const argsText = String(
    (usingRawPath ? options.positional[1] : options.positional[2]) || "",
  ).trim();

  let args = {};
  if (argsText) {
    try {
      args = JSON.parse(argsText);
    } catch (error) {
      throw new Error(`Args must be valid JSON: ${error.message}`);
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      throw new Error("Args must be a JSON object, e.g. '{\"limit\": 5}'.");
    }
  }

  let endpoint;
  if (usingRawPath) {
    let normalizedPath = String(options.sdkPath).replace(/^\/+/, "");
    if (!/^api\/[a-zA-Z0-9/_-]+$/.test(normalizedPath)) {
      throw new Error("--path must look like api/<endpoint> (no query string).");
    }
    // Normalize the way Express routes (case-insensitive, non-strict, slashes
    // collapsed) so route-equivalent variants like api/Token or
    // api/reminders/due/ cannot dodge the guards below. Guard and call the
    // same normalized path so the checked string is the executed string.
    normalizedPath = normalizedPath
      .toLowerCase()
      .replace(/\/{2,}/g, "/")
      .replace(/\/+$/, "");
    // api/token is control-plane: the CLI mints the build API token itself,
    // and that endpoint's response is a token whose scopes come from the
    // request body, not from the CLI mint — so the write gate cannot see
    // them. Calling it as a data endpoint would hand back a write-capable
    // token without --allow-write. It is not a data method; reject it.
    if (/^api\/token(\/|$)/.test(normalizedPath)) {
      throw new Error(
        "api/token is not a callable SDK endpoint. The CLI mints build API " +
          "tokens internally for sdk calls.",
      );
    }
    // --path is for endpoints not in the curated list. Reject curated paths
    // so their read/write safety handling cannot be bypassed via --path.
    const curatedMethodNames = SDK_CLI_METHOD_NAMES_BY_PATH.get(normalizedPath);
    if (curatedMethodNames) {
      throw new Error(
        `${normalizedPath} is a curated SDK endpoint. Call it as ` +
          `${curatedMethodNames.join(" or ")} (applies the correct read/` +
          "write handling). --path is only for endpoints not in `lumine sdk list`.",
      );
    }
    endpoint = { path: normalizedPath, scopes: SDK_CLI_READ_SCOPES };
  } else {
    if (!methodName) {
      throw new Error(
        'Usage: lumine sdk call <namespace.method> [jsonArgs]. Run `lumine sdk list`.',
      );
    }
    endpoint = SDK_CLI_METHODS[methodName];
    if (!endpoint) {
      throw new Error(
        `Unknown SDK method "${methodName}". Run \`lumine sdk list\`, or call ` +
          "the endpoint directly with --path api/<endpoint>.",
      );
    }
  }

  // Token-capability gate: a write-capable build API token must never be
  // minted (and write-tagged methods never called) without --allow-write,
  // regardless of whether the call came from the curated table, --path, or a
  // --scopes override.
  const requestedScopes = options.sdkScopes.length
    ? options.sdkScopes
    : endpoint.scopes || [];
  if (endpoint.publicRead && options.sdkScopes.length) {
    throw new Error(`${methodName} is a public read and does not use --scopes.`);
  }
  // A curated readOnly method (rewards.getStatus) needs a scope whose name is
  // write-capable but only ever sends its read operation; its own default
  // scopes do not trip the gate. Explicit --scopes overrides always do.
  const writeScopes =
    endpoint.readOnly && !options.sdkScopes.length
      ? []
      : requestedScopes.filter(isWriteCapableScope);
  // writeWhen covers endpoints that mutate under a read scope depending on
  // their args (e.g. reminders.getDue acknowledging due reminders).
  const writeByArgs =
    typeof endpoint.writeWhen === "function" && endpoint.writeWhen(args);
  const writeCapable =
    Boolean(endpoint.write) || writeScopes.length > 0 || writeByArgs;
  if (writeCapable && !options.allowWrite) {
    const reason = writeScopes.length
      ? `write scopes: ${writeScopes.join(", ")}`
      : "this call writes app data";
    throw new Error(
      `${methodName || endpoint.path} can mutate real app data ` +
        `(${reason}). Re-run with --allow-write.`,
    );
  }

  // Resolve the build target (local-only: --build or workspace metadata)
  // before any auth side effects, so invalid local input fails immediately
  // instead of after starting the device-login flow.
  const buildId = await resolveSdkBuildId(options);
  // Validate selectors before login/network calls. Public reads deliberately
  // carry no saved login, even when one is available in this CLI session.
  const newsUrl = endpoint.special === "newsRead"
    ? buildNewsReadUrl({ apiUrl: options.apiUrl, buildId, operation: endpoint.operation, args })
    : endpoint.special === "feedRead"
      ? buildFeedReadUrl({ apiUrl: options.apiUrl, buildId, args })
      : null;
  const auth = endpoint.publicRead ? null : await ensureAuth(options);
  if (auth) await assertAuthScope({ options, auth, scope: "build:sdk" });
  const attempts = [];
  let lastResult = null;

  if (endpoint.special === "newsRead" || endpoint.special === "feedRead") {
    for (let attempt = 0; attempt < options.repeat; attempt += 1) {
      lastResult = await executeSdkHttpCall({ options, method: "GET", url: newsUrl });
      attempts.push(lastResult);
      printSdkAttemptLine(attempts.length, lastResult);
    }
  } else if (endpoint.special === "leaderboardGet" || endpoint.special === "leaderboardSubmit") {
    const boardKey = String(args.boardKey || "default");
    const rest = { ...args };
    delete rest.boardKey;
    for (let attempt = 0; attempt < options.repeat; attempt += 1) {
      if (endpoint.special === "leaderboardGet") {
        const url = new URL(
          `${options.apiUrl}/build/${buildId}/leaderboards/${encodeURIComponent(boardKey)}`,
        );
        for (const [key, value] of Object.entries(rest)) {
          if (value !== null && value !== undefined) {
            url.searchParams.set(key, String(value));
          }
        }
        lastResult = await executeSdkHttpCall({
          options,
          method: "GET",
          url: url.toString(),
          authToken: auth.token,
        });
      } else {
        lastResult = await executeSdkHttpCall({
          options,
          method: "POST",
          url: `${options.apiUrl}/build/${buildId}/leaderboards/${encodeURIComponent(boardKey)}/submit`,
          authToken: auth.token,
          body: rest,
        });
      }
      attempts.push(lastResult);
      printSdkAttemptLine(attempts.length, lastResult);
    }
  } else if (endpoint.special === "rewards") {
    const scopes = requestedScopes.length ? requestedScopes : endpoint.scopes;
    const grant = await loadRewardRuntimeGrant({
      options,
      auth,
      buildId,
      methodName,
    });
    const tokenResult = await mintBuildApiToken({
      options,
      auth,
      buildId,
      scopes,
    });
    console.error(
      `token minted in ${tokenResult.ms}ms (scopes: ${
        tokenResult.scopes.join(", ") || "default"
      }); published-runtime reward grant loaded from the server`,
    );
    const body = endpoint.mapArgs ? endpoint.mapArgs(args) : args;
    for (let attempt = 0; attempt < options.repeat; attempt += 1) {
      lastResult = await executeSdkHttpCall({
        options,
        method: "POST",
        url: `${options.apiUrl}/build/${buildId}/api/${endpoint.routeBase || "rewards"}/${endpoint.operation}`,
        authToken: auth.token,
        body,
        buildApiToken: tokenResult.token,
        headers: { "x-build-reward-runtime": grant },
      });
      attempts.push(lastResult);
      printSdkAttemptLine(attempts.length, lastResult);
    }
  } else if (
    endpoint.special === "userDbQuery" ||
    endpoint.special === "userDbExec"
  ) {
    // viewer-db uses session auth (no build API token). Body is { sql, params }.
    const route = endpoint.special === "userDbExec" ? "exec" : "query";
    const body = { sql: args.sql, params: args.params };
    for (let attempt = 0; attempt < options.repeat; attempt += 1) {
      lastResult = await executeSdkHttpCall({
        options,
        method: "POST",
        url: `${options.apiUrl}/build/${buildId}/viewer-db/${route}`,
        authToken: auth.token,
        body,
      });
      attempts.push(lastResult);
      printSdkAttemptLine(attempts.length, lastResult);
    }
  } else {
    // Always request explicit scopes: an empty scopes body makes the server
    // fall back to its default scope set, which is write-capable.
    const scopes = requestedScopes.length
      ? requestedScopes
      : SDK_CLI_READ_SCOPES;
    const tokenResult = await mintBuildApiToken({
      options,
      auth,
      buildId,
      scopes,
    });
    console.error(
      `token minted in ${tokenResult.ms}ms (scopes: ${
        tokenResult.scopes.join(", ") || "default"
      })`,
    );
    const body = endpoint.mapArgs ? endpoint.mapArgs(args) : args;
    for (let attempt = 0; attempt < options.repeat; attempt += 1) {
      lastResult = await executeSdkHttpCall({
        options,
        method: "POST",
        url: `${options.apiUrl}/build/${buildId}/${endpoint.path}`,
        authToken: auth.token,
        body,
        buildApiToken: tokenResult.token,
      });
      attempts.push(lastResult);
      printSdkAttemptLine(attempts.length, lastResult);
    }
  }

  if (options.repeat > 1) {
    const timings = attempts.map((entry) => entry.ms);
    const total = timings.reduce((sum, ms) => sum + ms, 0);
    console.error(
      `latency over ${timings.length} calls: min ${Math.min(...timings)}ms · ` +
        `avg ${Math.round(total / timings.length)}ms · max ${Math.max(...timings)}ms`,
    );
  }

  // The printed JSON is the raw endpoint response. Some SDK wrappers reshape
  // it, so warn precisely where the SDK return shape differs.
  if (endpoint && endpoint.sdkReshape) {
    console.error(
      `note: raw endpoint response below — ${methodName}'s SDK wrapper ` +
        `reshapes it (${endpoint.sdkReshape}). See TWINKLE_BUILD_SDK.md.`,
    );
  }
  if (lastResult) {
    console.log(JSON.stringify(lastResult.data ?? lastResult.text, null, 2));
  }
  if (lastResult && !lastResult.ok) {
    process.exitCode = 1;
  }
}

function buildFeedReadUrl({ apiUrl, buildId, args }) {
  if (Object.keys(args).some((key) => !["limit", "cursor"].includes(key))) {
    throw new Error("Unexpected feed selector; accepted fields: limit, cursor.");
  }
  if (args.limit != null && (!Number.isSafeInteger(args.limit) || args.limit < 1)) {
    throw new Error("limit must be a positive integer (capped at 30).");
  }
  if (args.cursor != null && (typeof args.cursor !== "string" || args.cursor.length > 200)) {
    throw new Error("cursor must be the nextCursor string returned by feed.listHome.");
  }
  const url = new URL(`${apiUrl}/build/${buildId}/feed/home`);
  if (args.limit != null) url.searchParams.set("limit", String(Math.min(30, args.limit)));
  if (args.cursor != null) url.searchParams.set("cursor", args.cursor);
  return url.toString();
}

function buildNewsReadUrl({ apiUrl, buildId, operation, args }) {
  const allowed = operation === "edition" ? ["dayIndex", "revisionNumber"]
    : operation === "list" ? ["limit", "cursor"] : [];
  if (Object.keys(args).some((key) => !allowed.includes(key))) {
    throw new Error(`Unexpected newspaper selector; accepted fields: ${allowed.join(", ") || "none"}.`);
  }
  let suffix = "current";
  if (operation === "edition") {
    if (!Number.isSafeInteger(args.dayIndex) || args.dayIndex < 0) {
      throw new Error("dayIndex is required and must be a nonnegative integer.");
    }
    if (args.revisionNumber != null && (!Number.isSafeInteger(args.revisionNumber) || args.revisionNumber <= 0)) {
      throw new Error("revisionNumber must be a positive integer.");
    }
    suffix = `editions/${args.dayIndex}`;
  } else if (operation === "list") {
    if (args.limit != null && (!Number.isSafeInteger(args.limit) || args.limit < 1)) {
      throw new Error("limit must be a positive integer (capped at 30).");
    }
    if (args.cursor != null && (typeof args.cursor !== "string" || args.cursor.length > 200)) {
      throw new Error("cursor must be the string returned by news.listEditions.");
    }
    suffix = "editions";
  }
  const url = new URL(`${apiUrl}/build/${buildId}/news/${suffix}`);
  for (const [key, value] of operation === "edition"
    ? [["revision", args.revisionNumber]] : operation === "list"
      ? [["limit", args.limit == null ? null : Math.min(30, args.limit)], ["cursor", args.cursor]] : []) {
    if (value != null) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

export function printSdkAttemptLine(attemptNumber, result) {
  console.error(
    `#${attemptNumber} ${result.status}${result.ok ? " OK" : ""} · ` +
      `${result.bytes.toLocaleString()} bytes · ${result.ms}ms`,
  );
}

// The published-runtime reward grant is a server-issued, short-lived JWT that
// the canonical runtime payload carries only for the current approved
// published release. Reading it from that payload keeps every rewards call on
// the same verified path the app itself uses; the CLI never fabricates one.
export async function loadRewardRuntimeGrant({
  options,
  auth,
  buildId,
  methodName,
  request = requestJson,
}) {
  const payload = await request({
    url: `${options.apiUrl}/build/${buildId}/runtime?runtimeSource=published`,
    authToken: auth.token,
    timeoutMs: options.timeoutMs,
  });
  const grant = payload?.build?.rewardRuntimeGrant;
  if (typeof grant !== "string" || !grant) {
    throw new Error(
      `${methodName}: the server issued no published-runtime reward grant for build ${buildId}. ` +
        "Rewards exist only for the current approved public release (drafts, " +
        "private apps and unapproved releases return preview mode in the app), " +
        "and the grant is issued to the signed-in account. Nothing was called.",
    );
  }
  return grant;
}

export async function executeSdkHttpCall({
  options,
  method,
  url,
  authToken,
  body,
  buildApiToken,
  headers = {},
}) {
  const startedAt = Date.now();
  const { response, text } = await requestText({
    method,
    url,
    authToken,
    body,
    timeoutMs: options.timeoutMs,
    headers: {
      ...(buildApiToken ? { "x-build-api-token": buildApiToken } : {}),
      ...headers,
    },
  });
  return {
    ok: response.ok,
    status: response.status,
    ms: Date.now() - startedAt,
    bytes: Buffer.byteLength(text),
    data: parseJson(text),
    text,
  };
}

export async function resolveSdkBuildId(options) {
  if (options.buildIdFlag) {
    const buildId = resolveBuildId(options.buildIdFlag);
    if (buildId > 0) return buildId;
    throw new Error(`Invalid --build value: ${options.buildIdFlag}`);
  }
  const localProject = await findLocalProjectMetadata(
    options.dir ? path.resolve(options.dir) : process.cwd(),
  );
  const buildId = Number(localProject?.metadata?.buildId || 0);
  if (buildId > 0) return buildId;
  throw new Error(
    "No build workspace found. Run from a pulled workspace, pass --dir, or pass --build <id>.",
  );
}
