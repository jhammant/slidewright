# Presenting a deck

Click **Play** or press Command+Enter to start at the selected slide. Shift+Command+Enter starts at the first visible slide. On Windows and Linux, use Control in place of Command. **Present → Rehearse** opens just the Presenter, with a private slide preview.

## Choose a cut of the talk

In the navigator, open **Manage routes…**, choose **New route**, enter a title and optionally
a target in minutes. Select the new route and mark optional slides **Leave out of this route**.
Shift-click a range to change several at once. Omitted slides stay in the sorter for editing.
The status bar shows the included count, the total of any authored slide durations and the target.
Decks in another format have the same controls when their plug-in supports routes ([DIALECTS.md](DIALECTS.md)).

Play starts on the editor’s selected route. The arrow beside Play also lists the routes.
The Presenter’s route picker changes the remaining order while the audience stays on the
current slide. The phone uses that same order. Choose a dimmed thumbnail for a detour,
then **Back to** the starting slide and build. Picking an included thumbnail or typing its
slide number moves directly there. Play from Current Slide and Rehearse can start on an
omitted slide. Next then continues at the next included slide in source order. Backspace on the Stage also returns to the saved build.

Select an element, or highlight words while editing it, then choose **Format → Link to slide…**.
Use the same control to change or remove a link. A hidden appendix is reachable during a live
talk. For a portable HTML appendix, leave it out of the named routes and keep it globally visible.

Choose a route in **Export** to make a PDF, PNG set or picture-based PowerPoint. Single-file
HTML opens on the chosen cut and keeps the other routes. To review a suggested cut, choose
the **Whole deck** scope in Ask Claude, select **Make a shorter cut…** and enter the minutes.
The review explains each omission. Accept the proposal to apply the route as one undo.

## Move an object between slides

Duplicate the slide, rearrange the copy, then check **Morph from previous slide** in the
copy’s Slide inspector. The two slides need an element with the same `data-k`. The map on
the opening two slides of `examples/hello-deck` shows the effect. Play forward or backward
to see it. Press a key during the move to finish it immediately. Presenter previews show
the destination immediately.

## Read or loop a deck

- Choose **Present → Scroll View** or use the arrow beside **Play**. The Stage opens at
  the selected slide with every step visible. Scroll normally. Hidden slides and notes
  stay out of the page. In a shared HTML file, use the lower-right **Scroll view** link
  or open `walk.html?mode=scroll#landmarks`. The address follows the slide being read.
- Choose **Play on a Loop** in either menu for an unattended display. Enter the seconds
  per step or slide the first time. The deck remembers the interval. An individual slide’s
  **Loop seconds** field overrides it. Clear that field to use the deck interval again.
- Click the Stage or press a key there to pause. **Loop paused** appears in the lower left.
  Click or press a key again to resume. Playback wraps to the first visible slide once all
  the last slide’s steps have played.
- A single-file HTML export carries the same player. For a five-second loop open
  `walk.html?loop=5`. Setting `"loop": true` in `deck.json` starts the loop whenever
  the deck opens in present mode. With reduced motion enabled, playback is manual.

## Share the Stage

The audience window is titled `<deck title> - Slides`. It opens at the deck’s aspect ratio and can be resized before or during the call.

| Meeting app | What to share |
| --- | --- |
| Teams | Open **Share**, choose **Window**, then select `<deck title> - Slides`. |
| Google Meet | Open **Present now**, choose **A window**, select `<deck title> - Slides` and confirm the share. |
| Zoom | Open **Share**, choose the `<deck title> - Slides` application window and confirm. |

For a projector, extend your desktop to the second display. In the Presenter, choose **Full screen on…** and select the projector by name. Escape in the Stage returns it to a window.

In **Settings → Presenting**, **Hidden from screen sharing** is enabled by default. The same control is available during a talk. Slidewright asks macOS or Windows to exclude that window from capture and remembers your choice. Capture support depends on the OS and the meeting app. In particular, macOS apps using ScreenCaptureKit can still capture the Presenter during a whole-screen share. Share the Stage by window and check the meeting’s preview. Content protection cannot prevent someone photographing a screen.

## During the talk

- The large preview shows the current slide. **Next** shows the next build, then the first build of the next visible slide. Click in the Stage or navigate from the Presenter. Both follow the same position.
- Right, Down, Space, Page Down or Enter advances. Left, Up, Page Up or Backspace goes back. Home and End jump to the beginning and end. Click a thumbnail, or type a visible slide number and press Enter.
- **B** or **.** blanks and unblanks the Stage. Hold the mouse on the current preview to point. Enable **Pen** and drag to draw. **Clear** removes ink, as does changing slides.
- Use the minus and plus buttons beside **Speaker notes**, or set the size in **Settings → Presenting**. Scroll within the notes while staying on the slide.
- Elapsed time starts on the first advance. **Pause** freezes it and **Resume** continues. **Reset** returns to zero until the next advance. Set **Target** in minutes at any time. The elapsed time turns amber at 80% of the target and red after the target.
- Interactive blocks run on the Stage and in the Presenter’s current preview. Click, type and focus inside a block operate it without advancing; Escape returns focus to the deck. A clicker’s Page Down and Page Up still move the deck, except in a text field. Operating a block in the Presenter’s preview shows the same result on the Stage (and the other way round); the last change wins. Ink and pointing work everywhere else on the preview, and **Pen** covers blocks too.
- Web pages play when their slide is next or current, if you allowed their site. The first time a deck shows a site, Slidewright asks before the presentation starts. A page that is offline or not allowed shows a placeholder with its address. Page Down and Page Up still move the deck while a web page has focus.
- Links on the current slide (to other slides, back, or to a route) appear as buttons under the notes.
- **End** or closing either window ends the presentation. After more than a minute of elapsed time, Slidewright asks for confirmation. Escape in the Presenter always asks.

## Use a phone as the clicker

1. Connect the computer and phone to the same private Wi-Fi or Ethernet subnet. Start the presentation and choose **Phone Remote…** in the Presenter or the **Present** menu.
2. Choose a network address if the computer has several, then click **Turn On**. macOS may ask you to allow incoming connections. Scan the remote QR code with the phone’s camera, or type the address into its browser.
3. Use **Next** and **Previous** to move one click step or slide. The phone shows the current and next slide titles, notes and the Presenter’s elapsed time. **Black Screen** blanks the Stage. Tap **Restore Screen** to bring it back. The phone also follows changes made on the Stage or Presenter and reconnects after a network interruption.

Anyone on the same subnet with the remote code can read your notes and control the presentation. Keep this code private. The link uses ordinary HTTP on the selected network, so use a network you trust. Guest networks that isolate devices can prevent phones from connecting.

### Let the audience follow

In the same sheet, turn on **Let the audience follow** and share the **Audience code**. The presenter’s private code folds away. Each audience phone loads the visible slides as a single HTML page. **Stop following** holds the current build. **Follow presenter** catches up immediately. The audience copy omits hidden slides and notes. Live updates keep its route, slide number and build in sync. During a hidden appendix visit the audience stays on its last public slide. Deck formats that cannot export single-file HTML can still use the clicker. Interactive blocks run on each phone on their own, and web pages show as placeholders. The phone remote has no block controls.

The sheet counts open phone connections, including audience devices. Close the sheet to continue presenting. Switch off audience access to revoke its code, or choose **Turn Off** to disconnect every phone. Changing network addresses issues new codes. Ending the talk, closing its deck window or quitting Slidewright closes the listener. Every presentation starts with both links off. A phone that has already loaded the audience deck has received its visible slide content.
