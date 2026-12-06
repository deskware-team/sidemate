# sidemate 0.4.3

## New

- The first time you use sidemate, the island walks you through where it is, what clicking it does, how to hand it files, and where to bring it back from; replay it in Settings → About
- The first time you open the task window, the empty conversation shows a few examples you can click to fill in the input box
- Reads text and tables in scanned PDFs, photos and screenshots; when a website blocks a normal page read, it tries another way. Available with sidepass or DeepSeek; see Settings → Abilities
- During a full-screen slideshow or video, the island folds into a small handle at the top of the screen showing two little eyes; touch it with the mouse to bring it back
- The preview window shows formatted Markdown and CSV tables; Ctrl+F finds text, and the arrow keys switch files
- The bundled Python now includes libraries for working with data and drawing charts (numpy, pandas, matplotlib), so nothing extra needs installing
- The installer and the programs inside it are digitally signed

## Improved

- Confirmation cards first say in one sentence what will happen (which file gets deleted, which installer runs); the full command can be expanded. "Allow for this conversation" now says it won't ask again in this conversation
- Files that weren't taken (over 32 MB, unreadable types, subfolders inside a dragged folder) are listed in the conversation, and sidemate tells you about them truthfully
- When you stop a round, files it already wrote get an "unfinished" card; you can send files without typing anything; very long messages are folded
- Flowcharts, org charts and timelines made into files use the built-in drawing tool: faster, with editable boxes and connectors; in Word they stay on the page and don't cover your text
- New Word documents without a template use A4 paper
- Errors are in plain words: a key containing Chinese characters or spaces, a malformed address, or a wrong key is named directly; the technical text is under "Details"
- Usage numbers have units, and the usage page lists how many times each tool was used (web search, page reading, scanned-file reading, external tools); dates are written the same way everywhere
- "MCP" in Settings is now called "external tools", "News" is now "News subscriptions", and some unneeded explanatory text is gone
- Buttons and switches respond when pressed, and switches animate when toggled; rows and buttons of the same kind in Settings are the same size
- The preview window follows the font size setting; large Excel sheets load in parts instead of failing; text files saved by old Notepad (GBK) no longer show garbled characters
- Web page previews show images from the task folder; in very long Markdown files, Ctrl+F also finds text further down that isn't shown yet
- Line and bar charts in conversations no longer pile their numbers on top of each other; hover to see each point's value
- Usage now includes what scheduled news uses, and what a stopped or failed round already used
- When the task window is open on that conversation, finishing no longer pops a system notification; the island still changes its look
- The island opens and closes more smoothly, without the occasional one-frame jump
- Flowcharts, org charts and timelines come out tidier: text no longer shrinks too small or spills out of boxes, connectors don't cross other boxes, connectors in PowerPoint stay attached to shapes, and pages are 16:9; long flows that don't fit on one page split into two or three columns, and straight lines in Word are no longer slightly slanted
- When tidying spreadsheets, adding subtotals no longer overwrites existing rows, and unreadable characters are marked "【看不清】" instead of guessed

## Fixed

- Opening a conversation from history only accepts sidemate's own task folders, so an altered conversation record can't make sidemate touch files elsewhere
- The preview window no longer offers "Open" for runnable programs (.exe, .bat and the like); switching files no longer leaves a document stuck on page 1; temporary preview images are cleaned up
- After signing in with a trial code, the expiry date shown during setup matches the sidepass page
- After deleting the default model or its key, or signing out of sidepass, the default moves to a line that still works
- Web pages that can't be read are no longer described as "deleted"
- Works on computers set up with a company proxy
- Changing model settings no longer makes the island and windows stutter
- When the island is stuck on "Done", continuing in the same conversation switches it back to working; folding it at a screen edge no longer jumps
- The IME candidate window is no longer hidden behind the task window while you type in it
- The input box no longer collapses when you right-click it or click the empty space in the file row
- The island no longer shrinks to a thin line when the taskbar auto-hides or a window is maximized on a second monitor
- Right-clicking the island opens its menu even when another program is in front; choosing Settings or New task from it gives the new window focus
- Right-click menus on outputs and images in the task window are no longer covered by the window
- Asking about something else in a news conversation no longer makes sidemate convert the news to Word on its own
- When news generation runs past midnight, the day marked "generating" in the menu matches the day actually written
- Reopening the preview of a finished conversation still shows the materials you gave (pointing at your original files); if an original was moved or deleted, it says so
