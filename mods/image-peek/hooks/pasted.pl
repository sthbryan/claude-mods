# Finds the images people pasted into a Claude Code transcript (JSONL).
#
#   pasted.pl index   <transcript> <offset>                  one line per message: uuid offset length n,n,...
#                                                            then "@ <offset to go on from>"
#   pasted.pl extract <transcript> <offset> <length> <out>   writes that message's images to <out>-0, <out>-1, ...
#
# A transcript can pass 200 MB, too much to hand to the mod: this reads it in place.
use strict;
use warnings;
use MIME::Base64;

my ($mode, $path, $offset, $length, $out) = @ARGV;
open(my $in, '<:raw', $path) or die "cannot open: $!";
seek($in, $offset, 0);

if ($mode eq 'index') {
  while (my $line = <$in>) {
    last unless $line =~ /\n\z/; # still being written
    # An unescaped quote is a key of the row, never text somebody typed.
    if (index($line, '"imagePasteIds":[') >= 0
      && $line =~ /(?<!\\)"imagePasteIds":\[([\d,]+)\]/) {
      my $ids = $1;
      print "$1 $offset ", length($line), " $ids\n" if $line =~ /(?<!\\)"uuid":"([0-9a-f-]+)"/;
    }
    $offset += length($line);
  }
  print "@ $offset\n";
} else {
  read($in, my $line, $length);
  my $i = 0;
  while ($line =~ /"type":"image","source":\{[^{}]*?"data":"([A-Za-z0-9+\/=]+)"/g) {
    open(my $file, '>:raw', "$out-$i") or die "cannot write: $!";
    print $file decode_base64($1);
    close($file);
    $i++;
  }
  print "$i\n";
}
