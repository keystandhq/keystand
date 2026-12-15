# Homebrew formula template for the future keystandhq/homebrew-tap repo (Formula/keystand.rb).
# `deno task release formula` fills the version and sha256 placeholders from the release's SHA256SUMS and writes
# dist/release/keystand.rb (the release workflow attaches it); copy that file into the tap. See docs/release.md.
class Keystand < Formula
  desc "Get API keys from your logged-in browser in one command"
  homepage "https://keystand.dev"
  version "@@VERSION@@"
  license "Apache-2.0"

  on_macos do
    on_arm do
      url "https://github.com/keystandhq/keystand/releases/download/v@@VERSION@@/keystand-@@VERSION@@-darwin-arm64.tar.gz"
      sha256 "@@SHA256_DARWIN_ARM64@@"
    end
    on_intel do
      url "https://github.com/keystandhq/keystand/releases/download/v@@VERSION@@/keystand-@@VERSION@@-darwin-x64.tar.gz"
      sha256 "@@SHA256_DARWIN_X64@@"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/keystandhq/keystand/releases/download/v@@VERSION@@/keystand-@@VERSION@@-linux-arm64.tar.gz"
      sha256 "@@SHA256_LINUX_ARM64@@"
    end
    on_intel do
      url "https://github.com/keystandhq/keystand/releases/download/v@@VERSION@@/keystand-@@VERSION@@-linux-x64.tar.gz"
      sha256 "@@SHA256_LINUX_X64@@"
    end
  end

  def install
    bin.install "keystand", "keystand-helper"
    prefix.install "LICENSE", "THIRD_PARTY_NOTICES"
  end

  def caveats
    <<~EOS
      Next:
        keystand doctor
        Install the Keystand Chrome extension: https://keystand.dev/docs/#install
        Start the helper from your home folder: cd ~ && keystand-helper serve
        Pair it with the code the extension shows: keystand pair <code>
    EOS
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/keystand --version")
  end
end
