// Loaded ahead of a solution to give it its input from a file, because the debugger has no setting for that.
const fs = require('fs');

const input = process.env.CODEFORCES_INPUT;
delete process.env.CODEFORCES_INPUT;
if (input) {
  fs.closeSync(0);
  // A file that is opened gets the lowest free number. Windows keeps 0 taken.
  if (fs.openSync(input, 'r') !== 0) {
    const read = fs.readFileSync;
    fs.readFileSync = (file, ...rest) => read(file === 0 || file === '/dev/stdin' ? input : file, ...rest);
    Object.defineProperty(process, 'stdin', { value: fs.createReadStream(input) });
  }
}
