# Same Page

Two people, two iPads, one sheet of paper. Open the page, send your friend the link, and draw together live.

- Pen movement goes straight from one iPad to the other (WebRTC). If a network blocks that, it switches to an encrypted relay and keeps working.
- Apple Pencil pressure, palm rejection, pen, highlighter, eraser, any colour, endless page.
- Two fingers move and zoom. Two-finger tap is undo, three-finger tap is redo.
- The drawing is stored on each device. There is no server, no account and no build step: it is plain HTML, CSS and JavaScript.

`js/net.js` is the connection, `js/board.js` the drawing, `js/app.js` the pen input and buttons.

Test two screens side by side: `node test/serve.mjs`, then open http://localhost:4173/test/two-ipads.html
