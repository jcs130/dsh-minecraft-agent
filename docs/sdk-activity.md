# Using the shared activity, recovery and vision ports

The DSH goal service owns the only host loop. The SDK supplies activity advice, movement observations, original task receipts, recovery policy and image capture. The adapter never starts a second agent to run a plan.

## Availability

The public preview.353 SDK has read progress, movement, local notes and recovery practice. It lacks the newer ActivityPlanner, BlockedWorkFeedback, AutonomyRecoveryPolicy and companionTurn exports. The adapter uses those additional exports only when available. Verify both the SDK and the server pack in the deployment. A DSH version number alone cannot establish capability.

## Activity options

A trusted host can call `applyWithObserver(ctx, {configFile}, observer)` instead of `apply`. Supply an in-process function receiving the SDK runtime. Optional properties on that function are `restore({ctx, agent, continuation, sessionId})`, `inspect(tool, args, structuredContent, callId)` and a synchronous `activity({goal, execution, facts, nowMs, action})`. The host must keep its own goal, identity and permissions intact. Never load executable callbacks from a profile, command or chat.

An activity callback may return a scoped stageId, optional progress and target, and available prepare, explore, inspect or cooperate options. The SDK requires partnerReady for cooperation. Set goalOptionId to the option actually pursued, or null for unrelated actions. A short-lived visible peer alone cannot establish agreement. Use stable IDs within the current stage, renew scope on a real change of server task and withhold unverified progress.

The adapter binds an accepted native task to the owner captured before dispatch. Only a matching terminal in that run and world supplies an outcome. A read, a rejected proposal, speech delivery or an arbitrary change of position cannot complete a project. An owned DSH step window may retain original task identity without waking the host or authorizing another action. Manual pause, changed goal and disconnection invalidate attribution. Inspect status.activity for admission and terminal counters. Terminal counts can include a receipt whose local effect did not advance an objective.

## Practice and models

Configure independent models using [Harness² settings](harness2.md). The game pack selects the task event namespace. The training observer accepts only current, delivered, owned task receipts. Prior maps, worker receipts, cancelled or unknown work cannot authorize an extra attempt. An enabled recovery loop requires an explicit isolated worker and dedicated model. Adoption is a separate decision.

## Local images

For an image-capable Qwen llama.cpp route, mount DSH's local attachment service before the agent. Opt in with `"vision":{"enabled":true,"baseURL":"http://127.0.0.1:8080/v1"}` using the same URL as the active qwen-local provider. The local model alias must exactly match the configured model and its properties must declare vision support. Other providers and missing capabilities stay on structured game facts. The adapter admits SDK PNG results through the DSH attachment service. This can persist screenshots under the host's attachment directory. Use the host's normal privacy and retention controls. No independent image model is selected.

This feature does not change public SDK pins, account permissions, model credentials, the server's RPG contracts or voice transcription configuration.
