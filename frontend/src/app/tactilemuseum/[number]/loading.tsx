export default function MuseumArtworkLoading() {
  return (
    <main
      id="main-content"
      className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 md:px-8"
    >
      <h1 className="text-page font-bold">작품 안내</h1>
      <output className="mt-4 block text-muted-foreground">
        작품을 불러오고 있어요.
      </output>
    </main>
  );
}
