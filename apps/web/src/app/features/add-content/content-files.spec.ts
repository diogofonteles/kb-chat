import {
  kindOf,
  droppedFiles,
  pickedOf,
  sortFile,
  sortPicked,
} from './content-files.js';

const file = (name: string, size = 1) => new File(['x'.repeat(size)], name);

describe('sortFile (KBC-184)', () => {
  it.each([
    ['Caibalion.PDF', 'document'],
    ['notas.md', 'document'],
    ['foto.jpeg', 'document'],
    ['aula.mp3', 'audio'],
    ['aula.OPUS', 'audio'],
    ['aula.mp4', 'video'],
    ['aula.MKV', 'video'],
  ])('%s goes as %s', (name, role) => {
    expect(sortFile(file(name))).toEqual({ role, problem: '' });
  });

  it.each([
    ['.DS_Store', 'ignored'],
    ['Thumbs.db', 'ignored'],
    ['~$relatorio.docx', 'ignored'],
    ['programa.exe', 'refused'],
    ['sem-extensao', 'refused'],
  ])('%s does not go (%s) and says why', (name, role) => {
    const sorted = sortFile(file(name));
    expect(sorted.role).toBe(role);
    expect(sorted.problem).not.toBe('');
  });

  it.each(['Cofre/.obsidian/app.json', 'p/.git/config.txt', 'a/.trash/b.md'])(
    '%s is in a hidden folder: not content',
    (path) => {
      const name = path.split('/').at(-1) ?? '';
      expect(sortFile(file(name), path)).toEqual({
        role: 'ignored',
        problem: 'Fica numa pasta oculta.',
      });
    },
  );

  it('an empty document or audio does not go and says why', () => {
    expect(sortFile(file('a.pdf', 0))).toMatchObject({ role: 'refused' });
    expect(sortFile(file('a.mp3', 0))).toMatchObject({ role: 'refused' });
  });
});

describe('reading a folder', () => {
  it("a chosen folder keeps each file's place in it", () => {
    const inside = file('a.pdf');
    Object.defineProperty(inside, 'webkitRelativePath', {
      value: 'Pasta/sub/a.pdf',
    });
    const list = [inside, file('solto.pdf')] as unknown as FileList;
    expect(pickedOf(list).map((one) => one.path)).toEqual([
      'Pasta/sub/a.pdf',
      'solto.pdf',
    ]);
    expect(pickedOf(null)).toEqual([]);
  });

  const entryOf = (name: string): FileSystemEntry =>
    ({
      isFile: true,
      name,
      file: (done: (value: File) => void) => done(file(name)),
    }) as unknown as FileSystemEntry;

  /** A browser answers a folder in parts, and an empty one at the end. */
  const folder = (name: string, parts: FileSystemEntry[][]): FileSystemEntry =>
    ({
      isFile: false,
      name,
      createReader: () => {
        const left = [...parts];
        return {
          readEntries: (done: (value: FileSystemEntry[]) => void) =>
            done(left.shift() ?? []),
        };
      },
    }) as unknown as FileSystemEntry;

  const dropOf = (entries: (FileSystemEntry | null)[], files: File[] = []) =>
    ({
      items: entries.map((entry) => ({ webkitGetAsEntry: () => entry })),
      files: files as unknown as FileList,
    }) as unknown as DataTransfer;

  it('a dropped folder gives every file of every part and sub-folder', async () => {
    const many = Array.from({ length: 100 }, (_, n) => entryOf(`${n}.pdf`));
    const found = await droppedFiles(
      dropOf([
        folder('Pasta', [
          many,
          [entryOf('100.pdf'), folder('sub', [[entryOf('dentro.mp3')]])],
        ]),
        entryOf('solto.pdf'),
      ]),
    );
    expect(found).toHaveLength(103);
    expect(found.map((one) => one.path)).toContain('Pasta/sub/dentro.mp3');
    expect(found.map((one) => one.path)).toContain('solto.pdf');
  });

  it('a file or folder that cannot be read is listed with why, and the rest goes', async () => {
    const broken = {
      isFile: false,
      name: 'Trancada',
      createReader: () => ({
        readEntries: (_: unknown, failed: (err: Error) => void) =>
          failed(new Error('denied')),
      }),
    } as unknown as FileSystemEntry;
    const gone = {
      isFile: true,
      name: 'sumiu.pdf',
      file: (_: unknown, failed: (err: Error) => void) =>
        failed(new Error('not found')),
    } as unknown as FileSystemEntry;
    const found = await droppedFiles(
      dropOf([folder('Pasta', [[entryOf('a.pdf'), gone, broken]])]),
    );
    expect(found.map((one) => [one.path, one.unreadable ?? false])).toEqual([
      ['Pasta/a.pdf', false],
      ['Pasta/sumiu.pdf', true],
      ['Pasta/Trancada/', true],
    ]);
    // The same marker every time: dropping the folder again adds no second line.
    expect(found[1]?.file.lastModified).toBe(0);
    expect(found[2]?.file.lastModified).toBe(0);
    const sorted = found.map((one) => sortPicked(one));
    expect(sorted[0]).toEqual({ role: 'document', problem: '' });
    expect(sorted[1]).toEqual({
      role: 'refused',
      problem: 'Não foi possível ler este arquivo.',
    });
    expect(sorted[2]).toEqual({
      role: 'refused',
      problem: 'Não foi possível ler esta pasta.',
    });
  });

  it('a browser without entries gives the dropped files', async () => {
    const found = await droppedFiles(dropOf([null], [file('a.pdf')]));
    expect(found.map((one) => one.path)).toEqual(['a.pdf']);
  });
});

describe('kindOf (KBC-194)', () => {
  const of = (name: string) =>
    kindOf({ file: new File(['x'], name), ...sortFile(new File(['x'], name)) });
  it.each([
    ['a.mp3', 'audio'],
    ['a.WAV', 'audio'],
    ['a.mp4', 'video'],
    ['a.jpg', 'image'],
    ['a.JPEG', 'image'],
    ['a.png', 'image'],
    ['a.tif', 'image'],
    ['a.tiff', 'image'],
    ['a.webp', 'image'],
    ['a.pdf', 'text'],
    ['a.docx', 'text'],
    ['a.epub', 'text'],
    ['a.txt', 'text'],
    ['a.md', 'text'],
  ])('%s is %s', (name, kind) => {
    expect(of(name)).toBe(kind);
  });
});
