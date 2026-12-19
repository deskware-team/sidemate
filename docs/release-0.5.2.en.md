# sidemate 0.5.2

## New

- When a companion needs to touch something you haven't given it, it asks in the chat first: allow once, always allow, or deny. Answered cards stay in the chat
- Scheduled tasks have "Try once" in the sidebar, and a running one can be stopped anytime
- Scheduled tasks understand more ways of saying when: one-off ("check the weather in two minutes", "remind me at 3 pm tomorrow to hand in the report", up to the same date next year) and repeating at an interval or on a day of the month ("remind me to stand up every two hours", "remind me to pay rent on the 1st of every month")
- When something turns out well, say "do it like this from now on" and the companion saves how it did it for next time
- If a companion is still working when you quit, Desk asks you first

## Improved

- A companion's own tools only look in the folders you've given it; commands it runs ask you before changing anything elsewhere
- After an error, the conversation picks up where it left off, and the companion still remembers what you agreed on
- Dropped files are taken whatever their type or size, and folders come in with all their subfolders
- Very long messages and images the model can't open are handled by the companion instead of showing an error
- Error messages are shorter and make it clear what to click
- Long conversations use less quota
- Reading documents is more reliable: spreadsheets say how many rows there are, and Traditional Chinese and password-protected files are handled clearly
- First-run guidance is easier to follow, and the trial code is easier to find

## Fixed

- "Always allow" was forgotten after a restart
- A scheduled task got stuck forever when something needed your confirmation
- Running a scheduled task twice in one day overwrote the earlier results
- "Work on new files in this folder" silently stopped after the folder was deleted and recreated
- After deleting a scheduled task in the sidebar, the companion still said it existed
- The system notification for a scheduled task only said "{companion} replied", so you couldn't tell what the reminder was about, and clicking it did nothing
- When a scheduled task couldn't write its record, the letter said it twice and asked you to reply "OK" before it went ahead
- Task results showed a "letter from scheduled task …" header, and reminders were sent twice, once by the task and once by the companion
- Asking for a reminder "a year and a day from now" got "done" and really created a reminder more than a year out; now anything past the same date next year is turned down honestly
- A scheduled task running a command in the background could write outside its folder without asking; commands in the background now always wait for your approval
- Testing a custom model endpoint in Settings said "success" even when the endpoint sent back truncated or broken output; it now says the response is wrong
- Sending a very long message (or having one in the conversation) made the task window lag for a while; it is much smoother now
- A new request sent right after pressing "Stop" could be accepted but never answered; it now runs
- Letters from scheduled tasks showed bold markers and source links as raw text; they now render properly with clickable links
- After reloading the task window, its content turned invisible; it now opens with the window again
- One bad row in the run history broke the whole scheduled task list; it is now skipped on its own
- If the app was closed mid-task, that round silently disappeared after reopening
- Losing the network showed "sidepass signed out"
- With an unusable DeepSeek key, signing in with sidepass led back to the sign-in screen
- Signing out of sidepass and back in didn't switch the default model back to sidepass
- Double-clicking "Send" could land the second click on "Stop" and stop the new task
- Shortcuts could be recorded as system keys like Alt + F4
- Clicking the island while Settings was open left the task window half open
