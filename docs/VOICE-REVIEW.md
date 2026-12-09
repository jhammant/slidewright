# Review a deck by voice

Voice review lets you talk through a deck the way you would with a colleague sitting next to you.
Say what needs changing, click the things you mean, and Slidewright turns what you said into a
list of notes. One button then asks Claude to make the changes. You check every change before it
is applied.

## Start a review

Choose **Voice review** in the toolbar, or **Claude → Voice Review** (⇧⌘M). The Claude tab shows
the review. The first time, macOS asks whether Slidewright may use the microphone.

While the review is listening:

- Talk, and move through the slides with the navigator, the arrow keys or the step controls.
- Click anything on the slide to point at it: "this heading is too long" (click), "and move this
  next to that" (click, click). Each click puts a numbered pin on the slide and a matching number
  in the transcript. A click on bold or linked words points at their paragraph. Hold ⌘ to point at
  exactly the element under the pointer. A click on an empty part of the slide points at that spot.
- Clicks never select, edit or move anything, and links in the slide do not open.
- Click a pin's badge on the slide to remove it. Click a number in the transcript to go to its slide.
- Type into **Type a note** at any time. Enter adds the note.
- **Pause** turns the microphone off. Clicks still pin while paused.

Choose **Done** when you have finished. Shortcut: ⇧⌘M again.

## Notes

What you said becomes notes, grouped under each slide. A new note starts when you move to another
slide or pause for a couple of seconds. You can edit a note's words, remove pins, delete a note or
merge it with the one before.

- **Make these changes** sends the notes to Claude in one request. Claude sees the whole deck, so a
  note can ask for something on every slide ("make every heading sentence case"). It also sees a
  picture of each slide that has a note. The proposed changes appear in the Claude tab with a line
  per note saying whether Claude did it or skipped it and why. Accepting is one undo. Notes Claude
  did are cleared; skipped notes stay so you can reword them and send them again.
- **Keep talking** carries on listening. New speech adds notes after the ones you have.
- **Copy as Markdown** copies the notes, with each pin and where it is.
- **Hand off to Claude Code** opens the notes in Claude Code in a terminal.
- **Discard** throws the review away.

## Privacy

Speech is transcribed on your Mac by macOS. No audio is recorded or kept, and nothing is sent
anywhere until you choose **Make these changes**. Then the notes, the deck and pictures of its
slides go to Anthropic, as for any other Claude request.

An unfinished review is saved as you go, in Slidewright's own settings folder, never in the deck
folder. If Slidewright closes, the deck's Claude tab offers the review again with **Continue** and
**Discard**. It is deleted when you discard it or when all its notes have been done.

Only one review can listen at a time, across all windows. Presenting, closing the deck or quitting
stops listening and keeps the notes.

## Typed mode

When speech is not available the review carries on with typed notes and pins, and a sentence says
why:

- the Mac runs a macOS earlier than 26, or cannot transcribe on device;
- Slidewright is not allowed to use the microphone or speech recognition (a button opens System
  Settings);
- no sound reaches Slidewright from the microphone;
- the speech language model could not be installed.

## Choose the microphone

Voice review listens with the Mac's system default microphone unless you choose another. While a
review is listening or paused, the **Microphone** list in the review shows the one in use. Choose
another and the review switches to it at once. What you have already said is kept. While paused,
the new microphone is used when you choose **Resume**. The list is read again each time you open
it, so a microphone plugged in during the review appears.

**Settings → General → Voice review microphone** sets the same choice before a review starts. If
the microphone you chose is not connected, the review uses the system default and says so.

## Language and limits

Choose the language in **Settings → General → Voice review language**. The setting is hidden when
this Mac cannot transcribe speech.

Recognition can get unusual names wrong. Claude is told to prefer the reading that matches words on
the slide, and you can correct a note before sending it. Voice review works in the editor window
only, not while presenting.
