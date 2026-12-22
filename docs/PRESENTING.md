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

## Fly across the map

Choose **Move between slides → Fly across the map** at the bottom of the Slide inspector. It is a
deck-wide setting, saved as `"travel": "fly"` in deck.json ([FORMAT.md](FORMAT.md), section 5).
While presenting, the slides of the route sit on one large map and the view travels over it:
Next and Previous glide to the neighbouring slide, and a slide link, **Back** or a jump of more
than two slides pulls back a little before coming in. Click steps work as usual. Slides set to
**Morph from previous slide** sit on top of each other, so the Morph plays in place. With reduced
motion turned on in the system settings, slides cross-fade instead.

To see the whole talk, press **M** on the Stage or in the Presenter, choose **Map** in the
Presenter or **View → Map**, or pinch out on a trackpad or with two fingers on a touch screen (pinch
in over a slide to fly to it). A thin line joins the slides in order,
the current slide is outlined and the slides you have already shown are slightly dimmer. Use the arrow
keys to move the outline and Enter (or a click) to fly to that slide, or press **M** or Escape to
fly back to where you were. The map works in every deck, including ones that cut between slides.
The label at the top names the route; switching route in the Presenter re-lays the map.

The Presenter's **Fly across the map** switch turns flying off (or on) for this talk only, and
leaves deck.json alone. Previews in the Presenter, loop playback and Scroll View always cut. A
single-file HTML export carries the same map; open it and press **M**.

In the editor, **View → Map** shows the map of the selected route in place of the slide. Click a
slide, or choose one with the arrow keys and press Enter, to edit it; Escape or **Back to
editing** returns to the slide you were on. The map is read-only in this version: to reorder
slides, use the sorter.

## Show what is underneath, frame a demo, keep the eye on one point

- **Lens layer.** Choose **Insert → Lens Layer** to add a second picture to the current slide,
  such as the table under a map. The editor shows it whole, over a dimmed slide, while it or
  anything inside it is selected; otherwise a **Has a lens layer** chip on the slide selects it,
  and **Done** puts it away. In the Format tab choose its **Size**, **Shape** and what it is
  **Over** (the whole slide or one element). While presenting, the lens follows the pointer over
  the slide; on the Presenter, hover over the current-slide preview to move it on the Slides
  window. Press `L` on the Slides window to switch it off and on. Prints and exports leave the
  lens layer out. The sample's **Read the tide under the map** slide shows one.
- **Device frames.** Select an image, video, interactive block or web page. In the Format tab
  choose a **Frame** (Laptop, Phone or Browser window). Laptop and Phone reshape the element to
  the device (a 16:10 laptop screen, a tall 9:19.5 phone screen), centred where it was, with the
  device's longer side as long as the element's longer side, so a portrait picture becomes a
  laptop no wider than the picture was tall; a picture or video fills the screen, cropped
  rather than stretched. Browser window
  keeps the element's shape. A frame that would reach the slide edge is moved and shrunk to sit
  inside it with a margin. It is all one step, so Undo reverses it, and choosing **None** later
  restores the size, fit and place it had before. Tilt it with **Tilt left-right** and **Tilt
  up-down**; **Reset tilt** straightens it. The element still takes clicks and typing. The
  outline follows the tilted element; the resize handles stay on its untilted box. Exports draw
  the frame and tilt as a still.
- **Focus on the current step.** In the Steps tab, check **Soften earlier steps** for the slide,
  or **Soften earlier steps on every slide** for the deck. Earlier steps fade and blur a little
  when a later one appears; the editor's step preview shows the effect. Prints and exports
  show every step sharp.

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
- **M** shows the map of the talk on the Stage (see [Fly across the map](#fly-across-the-map)).
- **B** or **.** blanks and unblanks the Stage. Hold the mouse on the current preview to point.
- **D** turns drawing on and off, **X** switches the ink colour, **Z** removes the last stroke on the slide and **Shift+Z** clears the slide's ink. These keys work in the Slides window and the Presenter. See [Ink](#ink).
- Use the minus and plus buttons beside **Speaker notes**, or set the size in **Settings → Presenting**. Scroll within the notes while staying on the slide.
- Elapsed time starts on the first advance. **Pause** freezes it and **Resume** continues. **Reset** returns to zero until the next advance. Set **Target** in minutes at any time. The elapsed time turns amber at 80% of the target and red after the target.
- Interactive blocks run on the Stage and in the Presenter’s current preview. Click, type and focus inside a block operate it without advancing; Escape returns focus to the deck. A clicker’s Page Down and Page Up still move the deck, except in a text field. Operating a block in the Presenter’s preview shows the same result on the Stage (and the other way round); the last change wins. Ink and pointing work everywhere else on the preview, and **Pen** covers blocks too.
- Web pages play when their slide is next or current, if you allowed their site. The first time a deck shows a site, Slidewright asks before the presentation starts. A page that is offline or not allowed shows a placeholder with its address. Page Down and Page Up still move the deck while a web page has focus.
- Links on the current slide (to other slides, back, or to a route) appear as buttons under the notes.
- **End** or closing either window ends the presentation. After more than a minute of elapsed time, Slidewright asks for confirmation. Escape in the Presenter always asks.

## Show yourself in the slide

Choose **Insert → Camera** to add a camera element to the current slide: a rounded shape in the
lower-right corner. Move and resize it like any element. In the **Format** tab choose its **Shape**
(Circle, Rounded or Rectangle) and whether to **Mirror** the picture (on by default). The editor shows a
quiet person outline; check **Show camera** to preview the live picture there.

While you present, the Slides window shows your camera inside the shape, cropped to fill it. The camera
turns on one slide before a camera slide and off again once none is near. Choose which camera in
**Settings → General → Camera**; the system default is used otherwise. Slidewright uses the camera
only for decks that contain a camera element, and macOS asks once for permission. PDF, PNG and
PowerPoint exports show the empty shape. A single-file HTML export shows the camera of whoever opens
it, after their browser asks; audience phones never use theirs.

## Record a talk

Choose **Present → Record Talk…**, also in the menu beside **Play**. Pick the **Microphone** (the same
list and choice as voice review) and the **Size**, 1080p or 720p, then **Start Recording**. The talk
starts from the first slide and plays as usual in the Slides and Presenter windows.

- The recording is exactly the slide area of the Slides window, 30 frames a second, with animations,
  builds, Morph, videos and the camera element, plus your microphone. A deck that flies across the map
  is recorded flying, and a lens over the slide shows in the video where the pointer holds it. Ink, and
  the **M** map with its outline and label, show in the video where they are on the Slides window. A
  deck of any shape is recorded whole at its own shape, at the width and height the **Size** shows. It
  needs no screen-recording permission and records nothing else on your screen.
- The Presenter shows a red **Recording 0:42** with **Pause** and **Stop**. Nothing of it appears in
  the Slides window or the video. Blanking the Slides window records black.
  While waiting for the microphone, **Stop** cancels without asking you to save an empty file.
- **Stop** asks where to save the MP4 video (H.264 with AAC sound), suggesting
  `<deck title> - talk.mp4` in your Movies folder, then offers **Reveal in Finder**. The talk carries
  on, unrecorded, until you end it. **End**, or closing a presentation window, while recording
  finishes the recording first and then asks where to save it.
- You cannot switch to **Scroll View** or **Play on a Loop** until the recording is stopped, because
  they load the Slides window again.
- Cancel the save to keep the recording for later or discard it.
- If Slidewright quits or the Slides window stops unexpectedly, everything up to the last second is
  kept in the deck's `.slidewright/recordings` folder. The next time you open the deck, Slidewright
  offers to save it. If recording stops because of a size limit, excessive data rate or disk error, or
  because a deck script reloads the Slides page, Slidewright warns you and keeps completed fragments in
  the same folder.
- Not recorded: web pages embedded from other sites (they show as an empty area), images loaded from
  other sites (they are blank in the video and, while recording, in the Slides window, even when you
  allowed the site), sound played by the deck, and the pointer. Keep a slide's images in the deck's
  `assets/` folder to record them.
- While recording, a click on the Slides window advances the talk, but links and interactive blocks
  in the slide cannot be clicked there. Use the Presenter, or its current preview for blocks.
- Recording is for Slidewright decks; decks in other formats can be presented but not recorded.

## Ink

Press **D** in the Slides window or the Presenter, click **Draw** in the Presenter, or choose **Present → Draw on Slides**. The pointer becomes a pen: drag on the Slides window, or on the Presenter's current slide, to draw. A finger on a touch screen or a stylus draws too, and a second finger does not disturb the stroke. The Presenter shows **Drawing** with the keys while the pen is on. Clicks draw instead of advancing; the arrow keys and a clicker still move the talk. Press **D** again to put the pen down.

- Ink starts in the slide's accent colour. **X** switches to a second colour chosen for contrast with the slide's background (white on a dark slide, near-black on a light one), and back.
- **Z** removes the last stroke on the slide, and **Shift+Z** or **Clear ink** in the Presenter clears the slide. **Present → Clear All Ink** clears every slide.
- A stroke belongs to what it was drawn on: the element under the start of the stroke (the nearest element with a `data-k`), or the slide when there is none. When a later step, a window resize or a Morph moves or resizes that element, the ink moves and scales with it. Ink on an element that is not shown yet (a step not reached) is hidden until it appears. A Morph carries ink to the next slide when the same `data-k` is there; other slides that reuse the key do not show it.
- Ink lasts for the talk: leave a slide and come back and it is still there. It is never written into the deck, and ending the presentation discards it. Exports (PDF, PNG, PowerPoint, single-file HTML) never contain ink.
- With the pen on, the pointer only draws: a lens layer on the slide waits until you press **D** again. Flying
  across the map, ink travels with its slide; on the **M** map it stays on the current slide, and a click there
  picks a slide instead of drawing.
- The phone remote, the audience copy and Scroll View do not draw.
- A single-file HTML export opened in a browser has the same keys: **D**, **X**, **Z** and **Shift+Z** while presenting. Its ink stays in that browser tab.

## Use a phone as the clicker

1. Connect the computer and phone to the same private Wi-Fi or Ethernet subnet. Start the presentation and choose **Phone Remote…** in the Presenter or the **Present** menu.
2. Choose a network address if the computer has several, then click **Turn On**. macOS may ask you to allow incoming connections. Scan the remote QR code with the phone’s camera, or type the address into its browser.
3. Use **Next** and **Previous** to move one click step or slide. The phone shows the current and next slide titles, notes and the Presenter’s elapsed time. **Black Screen** blanks the Stage. Tap **Restore Screen** to bring it back. The phone also follows changes made on the Stage or Presenter and reconnects after a brief interruption on the phone.

Anyone on the same subnet with the remote code can read your notes and control the presentation. Keep this code private. The link uses ordinary HTTP on the selected network, so use a network you trust. Guest networks that isolate devices can prevent phones from connecting.

### Let the audience follow

In the same sheet, turn on **Let the audience follow** and share the **Audience code**. The presenter’s private code folds away. Each audience phone loads the visible slides as a single HTML page. **Stop following** holds the current build. **Follow presenter** catches up immediately. The audience copy omits hidden slides and notes. Live updates keep its route, slide number and build in sync. During a hidden appendix visit the audience stays on its last public slide. Deck formats that cannot export single-file HTML can still use the clicker. Interactive blocks run on each phone on their own, and web pages show as placeholders. The phone remote has no block controls.

The sheet counts open phone connections, including audience devices. Close the sheet to continue presenting. Switch off audience access to revoke its code, or choose **Turn Off** to disconnect every phone. If the presenting computer disconnects, reconnects or changes network address, the listener closes. On macOS, joining a different network also revokes both codes, even if the address stays the same. Choose **Turn On** again to issue new codes. Ending the talk, closing its deck window or quitting Slidewright closes the listener. Every presentation starts with both links off. A phone that has already loaded the audience deck has received its visible slide content.
