#!/usr/bin/env Rscript
# Entropy DESeq2 differential expression runner script
args <- commandArgs(trailingOnly = TRUE)
if (length(args) < 6) {
  stop("Usage: run_deseq2.R counts.tsv metadata.tsv condition_col ref_level test_level out_dir")
}
counts_path <- args[1]
meta_path   <- args[2]
cond_col    <- args[3]
ref_level   <- args[4]
test_level  <- args[5]
out_dir     <- args[6]

safe_ident <- function(val, label) {
  if (!grepl("^[A-Za-z][A-Za-z0-9_.-]{0,63}$", val)) {
    stop(paste("Invalid identifier for", label, ":", val))
  }
  val
}

cond_col   <- safe_ident(cond_col, "condition_col")
ref_level  <- safe_ident(ref_level, "ref_level")
test_level <- safe_ident(test_level, "test_level")

suppressPackageStartupMessages({
  library(DESeq2)
})

sep_c <- if (grepl("\\.csv$", counts_path, ignore.case = TRUE)) "," else "\t"
sep_m <- if (grepl("\\.csv$", meta_path, ignore.case = TRUE)) "," else "\t"

counts <- read.table(counts_path, header = TRUE, row.names = 1, sep = sep_c, check.names = FALSE)
meta   <- read.table(meta_path, header = TRUE, row.names = 1, sep = sep_m, check.names = FALSE)
if (!(cond_col %in% colnames(meta))) {
  stop(paste("Condition column not found in metadata:", cond_col))
}
common <- intersect(colnames(counts), rownames(meta))
counts <- round(as.matrix(counts[, common, drop = FALSE]))
meta   <- meta[common, , drop = FALSE]
meta[[cond_col]] <- relevel(factor(meta[[cond_col]]), ref = ref_level)

design_form <- reformulate(cond_col)
dds <- DESeqDataSetFromMatrix(countData = counts, colData = meta, design = design_form)
dds <- DESeq(dds)
res <- results(dds, contrast = c(cond_col, test_level, ref_level))
res_df <- as.data.frame(res)
res_df$gene <- rownames(res_df)
res_df <- res_df[, c("gene", "baseMean", "log2FoldChange", "lfcSE", "stat", "pvalue", "padj")]
res_df <- res_df[order(res_df$padj), ]

out_file <- file.path(out_dir, paste0(test_level, "_vs_", ref_level, ".deg.tsv"))
write.table(res_df, file = out_file, sep = "\t", quote = FALSE, row.names = FALSE)
cat("Wrote DEG results to", out_file, "\n")
