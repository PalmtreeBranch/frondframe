# Plant app

A made-up app, so nothing here belongs to a real product. This folder is a complete FrondFrame project.

| Before | | |
| --- | --- | --- |
| <img src="screenshots/01-today.png" width="200" alt="The app's list of plants that need water today"> | <img src="screenshots/02-plant.png" width="200" alt="One plant with a chart of its soil moisture"> | <img src="screenshots/03-light.png" width="200" alt="The light in a room, and plants that fit"> |

![The finished set in English](preview.jpg)

![The finished set in German](preview-german.jpg)

The app inside the phone is English in both. There are no German screenshots of it.

- `frondframe.json` holds the plan and the German words.
- `screenshots` are the raw pictures. `make-screenshots.mjs` draws them.
- `make-preview.mjs` draws the two pictures above. It also shows how to use FrondFrame from code.

To get the files for the store, run this in the package folder:

```bash
npm run build
node dist/cli.js render examples/plant-app
```

They go to `examples/plant-app/export`: 12 files, two languages in two sizes.
