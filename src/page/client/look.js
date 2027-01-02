/** The largest size on the screen. The picture itself is larger, for screens with many dots. */
const LARGEST = { width: 168, height: 44 };

/**
 * Shows the colour and the logo of the sending account. Both are only decoration: nothing waits for them, and a page
 * without them works the same. The room for the logo is there from the start, so nothing moves when it arrives or never does.
 * @param {{colours?:{light:string,dark:string,button:string,buttonText:string},logo?:{width:number,height:number}}|undefined} look
 * @param {HTMLElement} beside Has the name of the sender, which the logo stands next to.
 * @param {() => Promise<Blob>} read
 */
export function showLook(look, beside, read) {
  const { colours, logo } = look ?? {};
  if (colours) for (const [name, colour] of [['--own-light', colours.light], ['--own-dark', colours.dark], ['--own-button', colours.button], ['--own-button-text', colours.buttonText]])
    document.documentElement.style.setProperty(name, colour);
  if (!logo || beside.classList.contains('with-logo')) return;
  const size = Math.min(1, LARGEST.width / logo.width, LARGEST.height / logo.height);
  const place = document.createElement('span');
  place.className = 'logo';
  place.style.width = logo.width * size + 'px';
  place.style.aspectRatio = logo.width + ' / ' + logo.height;
  beside.prepend(place);
  beside.classList.add('with-logo');
  read().then(picture => {
    const image = document.createElement('img'), reader = new FileReader();
    // The name stands next to it, so there is nothing to read out.
    image.alt = '';
    image.addEventListener('load', () => place.append(image));
    reader.addEventListener('load', () => { image.src = String(reader.result); });
    reader.readAsDataURL(picture);
  }).catch(() => {});
}
