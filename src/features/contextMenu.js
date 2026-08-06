const { BrowserWindow, Menu, MenuItem, clipboard } = require('electron');

const navigation = require('../security/navigation');
const windowManager = require('../windows/windowManager');
const { allowedOrigins } = require('../config/environments');

/**
 * Right-click menu.
 *
 * Electron ships none at all, so without this a planner cannot copy a
 * reference out of a table cell, paste into a chat box, or correct a
 * misspelled word in a message — things every browser does for free.
 */

function spellingItems(parameters, webContents) {
  const suggestions = parameters.dictionarySuggestions || [];
  if (!parameters.misspelledWord) return [];

  const items = suggestions
    .slice(0, 5)
    .map(
      (suggestion) =>
        new MenuItem({
          label: suggestion,
          click: () => webContents.replaceMisspelling(suggestion),
        })
    );

  if (items.length === 0) {
    items.push(new MenuItem({ label: 'No suggestions', enabled: false }));
  }

  items.push(new MenuItem({ type: 'separator' }));
  items.push(
    new MenuItem({
      label: 'Add to dictionary',
      click: () =>
        webContents.session.addWordToSpellCheckerDictionary(parameters.misspelledWord),
    })
  );
  items.push(new MenuItem({ type: 'separator' }));

  return items;
}

function linkItems(parameters) {
  if (!parameters.linkURL) return [];

  return [
    new MenuItem({
      label: 'Open link in browser',
      click: () => navigation.openExternal(parameters.linkURL),
    }),
    new MenuItem({
      label: 'Open link in new window',
      click: () => windowManager.createPopoutWindow({ url: parameters.linkURL }),
      // Only meaningful for our own pages; an external link goes to the browser.
      visible: navigation.isInternalUrl(
        parameters.linkURL,
        allowedOrigins(windowManager.effectiveSettings())
      ),
    }),
    new MenuItem({
      label: 'Copy link address',
      click: () => clipboard.writeText(parameters.linkURL),
    }),
    new MenuItem({ type: 'separator' }),
  ];
}

function imageItems(parameters, webContents) {
  if (parameters.mediaType !== 'image') return [];

  return [
    new MenuItem({
      label: 'Copy image',
      click: () => webContents.copyImageAt(parameters.x, parameters.y),
    }),
    new MenuItem({
      label: 'Copy image address',
      click: () => clipboard.writeText(parameters.srcURL),
    }),
    new MenuItem({ type: 'separator' }),
  ];
}

function editingItems(parameters) {
  const { editFlags, isEditable, selectionText } = parameters;
  const hasSelection = Boolean(selectionText && selectionText.trim());

  const items = [];

  if (isEditable || hasSelection) {
    items.push(new MenuItem({ role: 'cut', enabled: editFlags.canCut }));
    items.push(new MenuItem({ role: 'copy', enabled: editFlags.canCopy }));
  }

  if (isEditable) {
    items.push(new MenuItem({ role: 'paste', enabled: editFlags.canPaste }));
    items.push(new MenuItem({ role: 'selectAll' }));
  }

  return items;
}

/**
 * @param {import('electron').WebContents} webContents
 */
function applyTo(webContents) {
  webContents.on('context-menu', (event, parameters) => {
    const items = [
      ...spellingItems(parameters, webContents),
      ...linkItems(parameters),
      ...imageItems(parameters, webContents),
      ...editingItems(parameters),
    ];

    if (items.length > 0) items.push(new MenuItem({ type: 'separator' }));

    items.push(
      new MenuItem({
        label: 'Reload',
        click: () => windowManager.reload(),
      })
    );
    items.push(
      new MenuItem({
        label: 'Inspect element',
        click: () => webContents.inspectElement(parameters.x, parameters.y),
      })
    );

    const menu = Menu.buildFromTemplate(items);
    menu.popup({ window: BrowserWindow.fromWebContents(webContents) });
  });
}

module.exports = { applyTo };
